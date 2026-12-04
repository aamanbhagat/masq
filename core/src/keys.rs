//! License key pools: a key admits up to its capacity of running browsers at once (one for a
//! CloakBrowser or free Clearcote key, the plan's limit for a paid Clearcote key), so the keys
//! together set how many browsers can run.
//!
//! A key is taken with [`KeyPool::lease`] and goes back to the pool when the returned
//! [`Lease`] is dropped, which happens when the browser exits for any reason.
use anyhow::{bail, Result};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct State {
    /// key -> who holds it (profile ids)
    in_use: HashMap<String, Vec<String>>,
    /// Keys the last license check rejected; skipped when leasing.
    invalid: HashSet<String>,
    /// Browsers a key admits at once, when it is more than one.
    capacity: HashMap<String, usize>,
}

pub struct KeyPool {
    state: Mutex<State>,
    /// What the keys are called in messages: "license key", "Clearcote key".
    label: &'static str,
}

impl Default for KeyPool {
    fn default() -> Self {
        KeyPool::new("license key")
    }
}

/// Every usable key already admits as many browsers as it can. It passes as soon as one of them closes, so a
/// launch that can wait (a flow, a warm-up session) waits instead of failing.
#[derive(Debug)]
pub struct AllInUse(String);

impl std::fmt::Display for AllInUse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for AllInUse {}

pub struct Lease {
    pool: Arc<KeyPool>,
    key: String,
    holder: String,
}

impl Lease {
    pub fn key(&self) -> &str {
        &self.key
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut st = self.pool.state.lock().unwrap();
        if let Some(holders) = st.in_use.get_mut(&self.key) {
            if let Some(i) = holders.iter().position(|h| *h == self.holder) {
                holders.remove(i);
            }
            if holders.is_empty() {
                st.in_use.remove(&self.key);
            }
        }
    }
}

/// `cb_1097e728…8ebb`: enough to tell keys apart without showing them.
pub fn mask(key: &str) -> String {
    let n = key.chars().count();
    if n <= 12 {
        return "•".repeat(n.max(4));
    }
    let head: String = key.chars().take(7).collect();
    let tail: String = key.chars().skip(n - 4).collect();
    format!("{head}…{tail}")
}

impl KeyPool {
    pub fn new(label: &'static str) -> Self {
        KeyPool { state: Default::default(), label }
    }

    /// Takes the first configured key that is valid and has room.
    /// With no keys configured it returns `None`: the wrapper's own key lookup applies.
    pub fn lease(self: &Arc<Self>, keys: &[String], holder: &str) -> Result<Option<Lease>> {
        if keys.is_empty() {
            return Ok(None);
        }
        let mut st = self.state.lock().unwrap();
        let usable: Vec<&String> = keys.iter().filter(|k| !st.invalid.contains(*k)).collect();
        if usable.is_empty() {
            bail!("None of your {}s are valid. Check them in Settings.", self.label);
        }
        let room = |st: &State, k: &String| st.in_use.get(k).map_or(0, Vec::len) < st.capacity.get(k).copied().unwrap_or(1);
        let Some(key) = usable.into_iter().find(|k| room(&st, k)).cloned() else {
            let n = keys.len() - st.invalid.iter().filter(|k| keys.contains(k)).count();
            return Err(AllInUse(format!(
                "All {n} {}{} in use. Stop a profile to launch another, or add a key in Settings.",
                self.label,
                if n == 1 { " is" } else { "s are" }
            ))
            .into());
        };
        st.in_use.entry(key.clone()).or_default().push(holder.to_string());
        Ok(Some(Lease { pool: self.clone(), key, holder: holder.to_string() }))
    }

    /// Records the result of a license check so invalid keys are skipped.
    pub fn set_validity(&self, results: &[(String, bool)]) {
        let mut st = self.state.lock().unwrap();
        for (key, valid) in results {
            if *valid {
                st.invalid.remove(key);
            } else {
                st.invalid.insert(key.clone());
            }
        }
    }

    /// How many browsers each key admits at once (a plan's seat limit).
    pub fn set_capacity(&self, caps: &[(String, usize)]) {
        let mut st = self.state.lock().unwrap();
        for (key, n) in caps {
            st.capacity.insert(key.clone(), (*n).max(1));
        }
    }

    pub fn holder(&self, key: &str) -> Option<String> {
        self.holders(key).into_iter().next()
    }

    pub fn holders(&self, key: &str) -> Vec<String> {
        self.state.lock().unwrap().in_use.get(key).cloned().unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(n: usize) -> Vec<String> {
        (1..=n).map(|i| format!("cb_key_number_{i:02}")).collect()
    }

    #[test]
    fn hands_out_each_key_once_and_refuses_when_full() {
        let pool = Arc::new(KeyPool::default());
        let k = keys(2);
        let a = pool.lease(&k, "p1").unwrap().unwrap();
        let b = pool.lease(&k, "p2").unwrap().unwrap();
        assert_ne!(a.key(), b.key());
        let full = pool.lease(&k, "p3").err().unwrap();
        assert!(full.downcast_ref::<AllInUse>().is_some(), "a full pool says so by type, so a launch can wait for a key");
        let err = full.to_string();
        assert!(err.contains("All 2 license keys are in use"), "{err}");
        assert_eq!(pool.holder(a.key()).as_deref(), Some("p1"));
    }

    #[test]
    fn key_returns_to_pool_when_lease_drops() {
        let pool = Arc::new(KeyPool::default());
        let k = keys(1);
        let a = pool.lease(&k, "p1").unwrap().unwrap();
        assert!(pool.lease(&k, "p2").is_err());
        drop(a);
        assert_eq!(pool.lease(&k, "p2").unwrap().unwrap().key(), k[0]);
    }

    #[test]
    fn skips_invalid_keys_and_allows_unlimited_without_keys() {
        let pool = Arc::new(KeyPool::default());
        let k = keys(2);
        pool.set_validity(&[(k[0].clone(), false)]);
        assert_eq!(pool.lease(&k, "p1").unwrap().unwrap().key(), k[1]);
        pool.set_validity(&[(k[1].clone(), false)]);
        assert!(pool.lease(&k, "p2").err().unwrap().to_string().contains("None of your license keys are valid"));
        assert!(pool.lease(&[], "p3").unwrap().is_none());
    }

    #[test]
    fn a_key_with_seats_admits_that_many_and_messages_name_the_pool() {
        let pool = Arc::new(KeyPool::new("Clearcote key"));
        let k = keys(1);
        pool.set_capacity(&[(k[0].clone(), 2)]);
        let a = pool.lease(&k, "p1").unwrap().unwrap();
        let _b = pool.lease(&k, "p2").unwrap().unwrap();
        let err = pool.lease(&k, "p3").err().unwrap().to_string();
        assert!(err.contains("All 1 Clearcote key is in use"), "{err}");
        assert_eq!(pool.holders(&k[0]), vec!["p1".to_string(), "p2".to_string()]);
        drop(a);
        assert_eq!(pool.holders(&k[0]), vec!["p2".to_string()]);
        assert!(pool.lease(&k, "p3").is_ok());
    }

    #[test]
    fn mask_hides_the_middle() {
        assert_eq!(mask("cb_1097e72894ee4a80a08e375e05128ebb"), "cb_1097…8ebb");
        assert_eq!(mask("short"), "•••••");
    }
}
