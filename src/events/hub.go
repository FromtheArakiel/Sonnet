package events

import "sync"

type Hub[T any] struct {
	mu      sync.Mutex
	next    uint64
	clients map[uint64]chan T
}

func NewHub[T any]() *Hub[T] {
	return &Hub[T]{clients: make(map[uint64]chan T)}
}

func (h *Hub[T]) Subscribe(buffer int) (<-chan T, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.next++
	id := h.next
	channel := make(chan T, buffer)
	h.clients[id] = channel
	var once sync.Once
	cancel := func() {
		once.Do(func() {
			h.mu.Lock()
			defer h.mu.Unlock()
			if existing, ok := h.clients[id]; ok {
				delete(h.clients, id)
				close(existing)
			}
		})
	}
	return channel, cancel
}

func (h *Hub[T]) Publish(value T) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for id, channel := range h.clients {
		select {
		case channel <- value:
		default:
			// A browser that cannot keep up reconnects to EventSource and
			// reconciles through the snapshot APIs.
			delete(h.clients, id)
			close(channel)
		}
	}
}
