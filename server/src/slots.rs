use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, RwLock,
};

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
}

pub struct SlotGuard {
    _permit: OwnedSemaphorePermit,
}

impl Slots {
    pub fn new(total: usize) -> Self {
        let total = total.max(1);
        Self {
            inner: RwLock::new(Arc::new(Semaphore::new(total))),
            total: AtomicUsize::new(total),
            waiting: AtomicUsize::new(0),
        }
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
    pub fn try_acquire(&self) -> Option<SlotGuard> {
        let sem = self.inner.read().unwrap().clone();
        sem.try_acquire_owned().ok().map(|p| SlotGuard { _permit: p })
    }

    /// Wait for a slot. `on_queue` is told the place in line once, before waiting.
    pub async fn acquire(&self, on_queue: impl FnOnce(usize)) -> SlotGuard {
        if let Some(g) = self.try_acquire() {
            return g;
        }
        let place = self.waiting.fetch_add(1, Ordering::Relaxed) + 1;
        on_queue(place);
        let sem = self.inner.read().unwrap().clone();
        let permit = sem.acquire_owned().await.expect("semaphore never closed");
        self.waiting.fetch_sub(1, Ordering::Relaxed);
        SlotGuard { _permit: permit }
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
}
