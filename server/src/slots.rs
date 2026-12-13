use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex, RwLock,
    },
};

use serde::Serialize;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// Chat slots on the model server.
///
/// llama.cpp splits its context between `-np` parallel slots. Sending more
/// requests than that makes them queue inside llama.cpp with no feedback, so
/// the gateway queues them itself and tells each waiting person their place.
pub struct Slots {
    inner: RwLock<Arc<Semaphore>>,
    total: AtomicUsize,
    waiting: AtomicUsize,
    holders: Arc<Mutex<BTreeMap<u64, Holder>>>,
    next: AtomicU64,
}

/// Who is using a slot, for the admin's "Right now" list.
#[derive(Debug, Clone, Serialize)]
pub struct Holder {
    /// The person, or None for Quill's own background jobs.
    pub name: Option<String>,
    pub color: Option<String>,
    /// What it's for: a chat title, "Code task", "Summing up a chat".
    pub what: String,
    pub since: i64,
}

impl Holder {
    pub fn person(name: &str, color: &str, what: impl Into<String>) -> Self {
        Self { name: Some(name.into()), color: Some(color.into()), what: what.into(), since: crate::util::now() }
    }
    pub fn quill(what: impl Into<String>) -> Self {
        Self { name: None, color: None, what: what.into(), since: crate::util::now() }
    }
}

pub struct SlotGuard {
    _permit: OwnedSemaphorePermit,
    id: u64,
    holders: Arc<Mutex<BTreeMap<u64, Holder>>>,
}

impl Drop for SlotGuard {
    fn drop(&mut self) {
        self.holders.lock().unwrap().remove(&self.id);
    }
}

impl Slots {
    pub fn new(total: usize) -> Self {
        let total = total.max(1);
        Self {
            inner: RwLock::new(Arc::new(Semaphore::new(total))),
            total: AtomicUsize::new(total),
            waiting: AtomicUsize::new(0),
            holders: Arc::default(),
            next: AtomicU64::new(1),
        }
    }

    fn guard(&self, permit: OwnedSemaphorePermit, holder: Holder) -> SlotGuard {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.holders.lock().unwrap().insert(id, holder);
        SlotGuard { _permit: permit, id, holders: self.holders.clone() }
    }

    /// Who holds a slot now, oldest first.
    pub fn holders(&self) -> Vec<Holder> {
        self.holders.lock().unwrap().values().cloned().collect()
    }

    /// Change the number of slots. Chats already running keep their permit on
    /// the old semaphore; new chats use the new one.
    pub fn resize(&self, total: usize) {
        let total = total.max(1);
        *self.inner.write().unwrap() = Arc::new(Semaphore::new(total));
        self.total.store(total, Ordering::Relaxed);
    }

    pub fn total(&self) -> usize {
        self.total.load(Ordering::Relaxed)
    }

    pub fn busy(&self) -> usize {
        let sem = self.inner.read().unwrap().clone();
        self.total().saturating_sub(sem.available_permits())
    }

    pub fn waiting(&self) -> usize {
        self.waiting.load(Ordering::Relaxed)
    }

    /// Take a slot now if one is free.
    #[cfg(test)]
    pub fn try_acquire(&self) -> Option<SlotGuard> {
        self.try_acquire_as(Holder::quill("Background job"))
    }

    pub fn try_acquire_as(&self, holder: Holder) -> Option<SlotGuard> {
        let sem = self.inner.read().unwrap().clone();
        let p = sem.try_acquire_owned().ok()?;
        Some(self.guard(p, holder))
    }

    /// Wait for a slot. `on_queue` is told the place in line once, before waiting.
    #[cfg(test)]
    pub async fn acquire(&self, on_queue: impl FnOnce(usize)) -> SlotGuard {
        self.acquire_as(Holder::quill("Background job"), on_queue).await
    }

    pub async fn acquire_as(&self, holder: Holder, on_queue: impl FnOnce(usize)) -> SlotGuard {
        if let Some(g) = self.try_acquire_as(holder.clone()) {
            return g;
        }
        let place = self.waiting.fetch_add(1, Ordering::Relaxed) + 1;
        on_queue(place);
        let sem = self.inner.read().unwrap().clone();
        let permit = sem.acquire_owned().await.expect("semaphore never closed");
        self.waiting.fetch_sub(1, Ordering::Relaxed);
        self.guard(permit, Holder { since: crate::util::now(), ..holder })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn queues_beyond_capacity() {
        let slots = Arc::new(Slots::new(1));
        let first = slots.try_acquire().expect("free slot");
        assert_eq!(slots.busy(), 1);
        assert!(slots.try_acquire().is_none());

        let s2 = slots.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let waiter = tokio::spawn(async move {
            let _g = s2.acquire(|place| tx.send(place).unwrap()).await;
        });
        assert_eq!(rx.await.unwrap(), 1);
        drop(first);
        waiter.await.unwrap();
        assert_eq!(slots.waiting(), 0);
    }

    #[test]
    fn holders_come_and_go() {
        let slots = Slots::new(2);
        let a = slots.try_acquire_as(Holder::person("Mom", "#a", "Dinners")).unwrap();
        let _b = slots.try_acquire_as(Holder::quill("Safety check")).unwrap();
        let h = slots.holders();
        assert_eq!(h.len(), 2);
        assert_eq!(h[0].name.as_deref(), Some("Mom"));
        drop(a);
        assert_eq!(slots.holders().len(), 1);
        assert_eq!(slots.holders()[0].what, "Safety check");
    }
}
