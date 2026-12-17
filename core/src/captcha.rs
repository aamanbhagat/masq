//! Settings → Captcha: the person's own captcha service, for flows' Solve captcha steps (runner/captcha.py does the
//! solving). Here: checking the settings, the free balance call that checks a key when it is saved, and what a run
//! is sent (only when its flow can solve a captcha, so the key goes nowhere it isn't needed).

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::time::Duration;

use crate::profiles::Settings;

/// The services Masq can use, with their API addresses (the same createTask/getTaskResult/getBalance API).
pub const PROVIDERS: [(&str, &str, &str); 3] = [
    ("2captcha", "2Captcha", "https://api.2captcha.com"),
    ("anticaptcha", "Anti-Captcha", "https://api.anti-captcha.com"),
    ("capsolver", "CapSolver", "https://api.capsolver.com"),
];
pub const DEFAULT_MAX_PAID: u32 = 10;

fn provider(id: &str) -> Option<(&'static str, &'static str, &'static str)> {
    PROVIDERS.iter().copied().find(|p| p.0 == id)
}

/// Checks the captcha settings before a save.
pub fn check(s: &mut Settings) -> Result<()> {
    s.captcha_key = s.captcha_key.trim().to_string();
    s.captcha_provider = s.captcha_provider.trim().to_string();
    if !s.captcha_provider.is_empty() && provider(&s.captcha_provider).is_none() {
        bail!("Masq doesn't know the captcha service {:?}.", s.captcha_provider);
    }
    if s.captcha_key.chars().any(char::is_whitespace) {
        bail!("A captcha service key has no spaces in it.");
    }
    if !s.captcha_provider.is_empty() && s.captcha_key.is_empty() {
        bail!("Paste your captcha service's API key, or choose None.");
    }
    if s.captcha_max_paid > 1000 {
        bail!("A run may pay for at most 1000 captcha solves.");
    }
    Ok(())
}

/// What a runner is sent for Solve captcha steps: the service, or null without one.
pub fn config(s: &Settings) -> Value {
    if s.captcha_provider.is_empty() || s.captcha_key.trim().is_empty() {
        Value::Null
    } else {
        json!({ "provider": s.captcha_provider, "key": s.captcha_key, "max_paid": s.captcha_max_paid,
                "share_proxy": s.captcha_share_proxy && s.captcha_provider == "2captcha" })
    }
}

/// What a profile the person opened is told for "Solve captchas while I browse": null when it is off, otherwise
/// the service (or null: solving in the browser only).
pub fn watch(s: &Settings) -> Value {
    if s.captcha_auto { json!({ "service": config(s) }) } else { Value::Null }
}

/// Can a flow, or a flow it may run, solve a captcha: a Solve captcha step, or the setting (or a "Bot checks from
/// here" step) that solves bot checks: "solve" or "solve_go" (runner/captcha.py BOT_CHECKS)?
pub fn used_by(flow: &Value, flows: &Value) -> bool {
    fn solving(mode: Option<&str>) -> bool {
        matches!(mode, Some("solve") | Some("solve_go"))
    }
    fn has(v: &Value) -> bool {
        match v {
            Value::Object(o) => match o.get("type").and_then(Value::as_str) {
                Some("captcha") => true,
                Some("bot_checks") if solving(o.get("p").and_then(|p| p.get("mode")).and_then(Value::as_str)) => true,
                _ => o.values().any(has),
            },
            Value::Array(a) => a.iter().any(has),
            _ => false,
        }
    }
    let solves = |f: &Value| has(&f["steps"]) || solving(f["settings"]["bot_checks"].as_str());
    solves(flow) || flows.as_object().map(|m| m.values().any(solves)).unwrap_or(false)
}

/// The account's balance in US dollars: a free call, so it is how a key is checked.
pub async fn balance(provider_id: &str, key: &str) -> Result<f64> {
    let Some((_, name, base)) = provider(provider_id) else { bail!("Choose a captcha service.") };
    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build()?;
    let res = http.post(format!("{base}/getBalance")).json(&json!({ "clientKey": key })).send().await
        .map_err(|e| anyhow::anyhow!("Couldn't reach {name} to check the key: {}", without_url(e)))?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    explain(name, status.as_u16(), &body)?;
    Ok(body["balance"].as_f64().unwrap_or(0.0))
}

fn without_url(e: reqwest::Error) -> String {
    // reqwest's message names the URL; the reason is what helps.
    if e.is_timeout() { "it didn't answer in time".into() } else { e.without_url().to_string() }
}

/// Ok when the service's reply is not an error, else what to tell the person.
fn explain(name: &str, status: u16, body: &Value) -> Result<()> {
    let code = body["errorCode"].as_str().unwrap_or("");
    let failed = status >= 400 || body["errorId"].as_i64().unwrap_or(0) != 0 || !body.is_object();
    if !failed {
        return Ok(());
    }
    if status == 401 || matches!(code, "ERROR_KEY_DOES_NOT_EXIST" | "ERROR_KEY_DENIED_ACCESS" | "ERROR_WRONG_USER_KEY") {
        bail!("{name} didn't accept that key. Copy it again from your {name} account.");
    }
    if code == "ERROR_IP_NOT_ALLOWED" {
        bail!("{name} doesn't allow this computer's IP address for that key. Allow it in your {name} account.");
    }
    let desc = body["errorDescription"].as_str().unwrap_or("").trim();
    if code.is_empty() {
        bail!("{name} answered HTTP {status}.");
    }
    bail!("{name} answered {code}{}", if desc.is_empty() { String::new() } else { format!(": {desc}") });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(provider: &str, key: &str) -> Settings {
        Settings { captcha_provider: provider.into(), captcha_key: key.into(), ..Default::default() }
    }

    #[test]
    fn browsing_solves_only_when_switched_on_and_carries_the_service() {
        let mut s = settings("capsolver", "CAP-123456");
        assert_eq!(watch(&s), Value::Null);
        s.captcha_auto = true;
        assert_eq!(watch(&s)["service"]["provider"], "capsolver");
        s.captcha_provider.clear();
        assert_eq!(watch(&s), json!({ "service": null }), "on without a service: solving in the browser only");
    }

    #[test]
    fn settings_are_checked() {
        let mut s = settings(" capsolver ", "  CAP-123 ");
        check(&mut s).unwrap();
        assert_eq!((s.captcha_provider.as_str(), s.captcha_key.as_str()), ("capsolver", "CAP-123"));
        assert!(check(&mut settings("deathbycaptcha", "k")).unwrap_err().to_string().contains("doesn't know"));
        assert!(check(&mut settings("2captcha", "")).unwrap_err().to_string().contains("Paste"));
        assert!(check(&mut settings("2captcha", "a b")).unwrap_err().to_string().contains("no spaces"));
        let mut none = settings("", "");
        check(&mut none).unwrap();
        let mut many = Settings { captcha_max_paid: 5000, ..settings("2captcha", "k") };
        assert!(check(&mut many).is_err());
    }

    #[test]
    fn a_run_gets_the_service_only_with_a_key_and_the_proxy_only_for_2captcha() {
        assert_eq!(config(&settings("", "k")), Value::Null);
        assert_eq!(config(&settings("2captcha", " ")), Value::Null);
        let mut s = settings("capsolver", "k");
        s.captcha_share_proxy = true;
        assert_eq!(config(&s), json!({"provider": "capsolver", "key": "k", "max_paid": DEFAULT_MAX_PAID, "share_proxy": false}));
        s.captcha_provider = "2captcha".into();
        assert_eq!(config(&s)["share_proxy"], json!(true));
    }

    #[test]
    fn flows_that_can_solve_are_found() {
        let step = json!({"steps": [{"type": "if", "branches": [{"k": "then", "steps": [{"type": "captcha", "p": {}}]}]}]});
        assert!(used_by(&step, &json!({})));
        assert!(used_by(&json!({"steps": [], "settings": {"bot_checks": "solve"}}), &json!({})));
        assert!(used_by(&json!({"steps": [{"type": "call"}]}), &json!({"sub": step})));
        assert!(!used_by(&json!({"steps": [{"type": "goto"}], "settings": {"bot_checks": "pause"}}), &json!({})));
        assert!(used_by(&json!({"steps": [], "settings": {"bot_checks": "solve_go"}}), &json!({})));
        assert!(!used_by(&json!({"steps": [], "settings": {"bot_checks": "ignore"}}), &json!({})));
        assert!(used_by(&json!({"steps": [{"type": "bot_checks", "p": {"mode": "solve_go"}}]}), &json!({})));
        assert!(!used_by(&json!({"steps": [{"type": "bot_checks", "p": {"mode": "ignore"}}]}), &json!({})));
    }

    #[test]
    fn service_errors_are_said_plainly() {
        let e = |status, body: Value| explain("2Captcha", status, &body).unwrap_err().to_string();
        assert!(e(200, json!({"errorId": 1, "errorCode": "ERROR_KEY_DOES_NOT_EXIST"})).contains("didn't accept that key"));
        assert!(e(401, json!({"errorId": 1})).contains("didn't accept that key"));
        assert!(e(200, json!({"errorId": 2, "errorCode": "ERROR_X", "errorDescription": "why"})).ends_with("ERROR_X: why"));
        assert!(e(502, Value::Null).contains("HTTP 502"));
        assert!(explain("2Captcha", 200, &json!({"errorId": 0, "balance": 1.5})).is_ok());
    }
}
