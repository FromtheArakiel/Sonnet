package tests

import (
	"testing"

	eventspkg "sonnet/src/events"
)

func TestHubPublishesAndUnsubscribes(t *testing.T) {
	hub := eventspkg.NewHub[int]()
	first, cancelFirst := hub.Subscribe(1)
	second, cancelSecond := hub.Subscribe(1)
	defer cancelSecond()

	hub.Publish(7)
	if value := <-first; value != 7 {
		t.Fatalf("first value = %d", value)
	}
	if value := <-second; value != 7 {
		t.Fatalf("second value = %d", value)
	}
	cancelFirst()
	hub.Publish(9)
	if value := <-second; value != 9 {
		t.Fatalf("second value after unsubscribe = %d", value)
	}
}

func TestHubDisconnectsSlowSubscriber(t *testing.T) {
	hub := eventspkg.NewHub[int]()
	slow, cancel := hub.Subscribe(1)
	defer cancel()
	hub.Publish(1)
	hub.Publish(2)
	if value, open := <-slow; !open || value != 1 {
		t.Fatalf("first slow-client event = %d, open=%v", value, open)
	}
	if _, open := <-slow; open {
		t.Fatal("overflowing subscriber remained connected")
	}
}
