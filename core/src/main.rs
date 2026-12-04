#[tokio::main]
async fn main() {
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
