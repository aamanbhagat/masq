use std::path::PathBuf;

fn env_truthy(name: &str) -> bool {
    std::env::var(name)
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
}

fn parse_web_args() -> Option<Result<masq::WebConfig, String>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        eprintln!(
            "Usage: masq-core [--web] [--host <ip>] [--port <port>] [--static <dir>] [--token <secret>] [--vnc-url <url>]\n\
             Without --web, runs in stdio JSON-lines mode for the Tauri desktop app.\n\
             Env: MASQ_WEB=1, MASQ_WEB_HOST, MASQ_WEB_PORT, MASQ_WEB_DIR, MASQ_WEB_TOKEN, MASQ_VNC_URL, MASQ_DATA_DIR"
        );
        std::process::exit(0);
    }

    let web_mode = args.iter().any(|a| a == "--web") || env_truthy("MASQ_WEB");
    if !web_mode {
        return None;
    }

    let mut cfg = masq::WebConfig::default();
    if let Ok(h) = std::env::var("MASQ_WEB_HOST").map(|s| s.trim().to_string()) {
        if !h.is_empty() {
            cfg.host = h;
        }
    }
    if let Ok(p) = std::env::var("MASQ_WEB_PORT") {
        if !p.trim().is_empty() {
            cfg.port = match p.trim().parse::<u16>() {
                Ok(n) => n,
                Err(_) => return Some(Err(format!("Invalid MASQ_WEB_PORT: {p}"))),
            };
        }
    }
    if let Ok(d) = std::env::var("MASQ_WEB_DIR").map(|s| s.trim().to_string()) {
        if !d.is_empty() {
            cfg.static_dir = PathBuf::from(d);
        }
    }
    if let Ok(t) = std::env::var("MASQ_WEB_TOKEN").map(|s| s.trim().to_string()) {
        if !t.is_empty() {
            cfg.token = t;
        }
    }
    if let Ok(v) = std::env::var("MASQ_VNC_URL").map(|s| s.trim().to_string()) {
        if !v.is_empty() {
            cfg.vnc_url = Some(v);
        }
    }

    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let next = |idx: &mut usize| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("Missing value for {flag}"))
        };
        match flag {
            "--web" => {}
            "--host" => match next(&mut i) {
                Ok(v) => cfg.host = v,
                Err(e) => return Some(Err(e)),
            },
            "--port" => match next(&mut i).and_then(|v| v.parse::<u16>().map_err(|_| format!("Invalid port: {v}"))) {
                Ok(v) => cfg.port = v,
                Err(e) => return Some(Err(e)),
            },
            "--static" => match next(&mut i) {
                Ok(v) => cfg.static_dir = PathBuf::from(v),
                Err(e) => return Some(Err(e)),
            },
            "--token" => match next(&mut i) {
                Ok(v) => cfg.token = v,
                Err(e) => return Some(Err(e)),
            },
            "--vnc-url" => match next(&mut i) {
                Ok(v) => cfg.vnc_url = if v.trim().is_empty() { None } else { Some(v) },
                Err(e) => return Some(Err(e)),
            },
            other => return Some(Err(format!("Unknown argument: {other}"))),
        }
        i += 1;
    }

    Some(Ok(cfg))
}

#[tokio::main]
async fn main() {
    if let Some(parsed) = parse_web_args() {
        let cfg = match parsed {
            Ok(c) => c,
            Err(e) => {
                eprintln!("masq-core: {e}");
                std::process::exit(2);
            }
        };
        let display_host = if cfg.host == "0.0.0.0" || cfg.host == "::" { "127.0.0.1" } else { &cfg.host };
        let local_url = format!("http://{display_host}:{}/#token={}", cfg.port, cfg.token);
        eprintln!("Masq Web Mode v{}", env!("CARGO_PKG_VERSION"));
        eprintln!("  Listening:    {}:{}", cfg.host, cfg.port);
        eprintln!("  UI folder:    {}", cfg.static_dir.display());
        eprintln!("  Access token: {}", cfg.token);
        eprintln!("  Open URL:     {local_url}");
        if let (Ok(cs), Ok(domain)) = (std::env::var("CODESPACE_NAME"), std::env::var("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN")) {
            if !cs.trim().is_empty() && !domain.trim().is_empty() {
                eprintln!("  Codespace UI: https://{cs}-{}.{domain}/#token={}", cfg.port, cfg.token);
                if cfg.vnc_url.is_none() {
                    eprintln!("  Live Screen:  https://{cs}-6080.{domain}/");
                }
            }
        }
        if let Some(vnc) = &cfg.vnc_url {
            eprintln!("  Live Screen:  {vnc}");
        }
        if let Err(e) = masq::serve_web(cfg).await {
            eprintln!("masq-core: {e:#}");
            std::process::exit(1);
        }
        std::process::exit(0);
    }

    if let Err(e) = masq::serve().await {
        eprintln!("masq-core: {e:#}");
        // The same on the line the app reads, so its window can say why (another Masq has the data, the data
        // folder can't be used) instead of only that the core is gone.
        println!("{}", serde_json::json!({ "event": "core-failed", "payload": format!("{e:#}") }));
        std::process::exit(1);
    }
    // Leaves now: a read of the input that is still waiting (the core was told to end by a signal, with the app
    // still there) would otherwise keep the process alive until the app's next request.
    std::process::exit(0);
}
