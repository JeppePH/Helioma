//! The HTTP client for the internet services Helioma asks (weather, place search), and error
//! messages that say what actually went wrong.

use std::time::Duration;

/// A client that uses the PC's proxy settings and trusts both the built-in root certificates and
/// the ones installed on the PC (so a network or antivirus that inspects HTTPS still works).
pub fn client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(10))
        .user_agent(concat!("Helioma/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("http client")
}

/// `what` plus the whole chain of causes behind a request error, and a plain hint when the cause
/// is a common one. reqwest's own message is only "error sending request"; the reason is in the
/// errors underneath it.
pub fn explain(what: &str, e: &reqwest::Error) -> String {
    let mut causes: Vec<String> = Vec::new();
    let mut src: Option<&dyn std::error::Error> = Some(e);
    while let Some(err) = src {
        let text = err.to_string();
        // Strip the URL reqwest appends, and skip causes that repeat the one before.
        let text = text
            .split(" for url (")
            .next()
            .unwrap_or(&text)
            .trim()
            .to_string();
        if !text.is_empty() && !causes.iter().any(|c| c.contains(&text)) {
            causes.push(text);
        }
        src = err.source();
    }
    let mut msg = format!("{what}: {}", causes.join(": "));
    if let Some(hint) = hint(e, &causes.join(" ").to_lowercase()) {
        msg.push_str(" (");
        msg.push_str(hint);
        msg.push(')');
    }
    msg
}

fn hint(e: &reqwest::Error, all: &str) -> Option<&'static str> {
    if e.is_timeout() {
        Some("no answer in time: check the internet connection or firewall")
    } else if all.contains("dns") || all.contains("resolve") || all.contains("no such host") {
        Some("the name could not be looked up: check the internet connection or DNS")
    } else if all.contains("certificate") || all.contains("tls") || all.contains("handshake") {
        Some("the secure connection failed: an antivirus or firewall may be inspecting HTTPS")
    } else if all.contains("proxy") {
        Some("the proxy refused the connection: check the proxy settings")
    } else if all.contains("refused") || all.contains("unreachable") || all.contains("reset") {
        Some("the connection was blocked: check the firewall and internet connection")
    } else if e.is_status() {
        Some("the service answered with an error")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn explains_the_cause_of_a_send_error() {
        // Nothing listens on port 9 of localhost, so the connection is refused.
        let e = client(Duration::from_secs(5))
            .get("http://127.0.0.1:9/")
            .send()
            .await
            .unwrap_err();
        let msg = explain("can't get the weather", &e);
        assert!(msg.starts_with("can't get the weather: error sending request"));
        assert!(
            msg.len() > "can't get the weather: error sending request".len() + 5,
            "{msg}"
        );
        assert!(!msg.contains("127.0.0.1:9/"), "{msg}");
        println!("{msg}");
    }
}
