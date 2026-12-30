package postgres

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

func lockTimeoutErr() error {
	return &pgconn.PgError{Code: "55P03", Message: "canceling statement due to lock timeout"}
}

func TestRetrySchemaLockTimeoutRecoversAfterTransientBlocker(t *testing.T) {
	attempts := 0
	err := retrySchemaLockTimeoutValue(t, func(ctx context.Context) error {
		attempts++
		if attempts < 3 {
			return lockTimeoutErr()
		}
		return nil
	}, 2*time.Second, 5*time.Millisecond)
	if err != nil {
		t.Fatalf("expected retry to succeed, got %v", err)
	}
	if attempts != 3 {
		t.Fatalf("expected 3 attempts, got %d", attempts)
	}
}

func TestRetrySchemaLockTimeoutStopsAtBudget(t *testing.T) {
	attempts, err := retrySchemaLockTimeout(context.Background(), func(ctx context.Context) error {
		return lockTimeoutErr()
	}, 40*time.Millisecond, 10*time.Millisecond)
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "55P03" {
		t.Fatalf("expected final 55P03 error, got %v", err)
	}
	if attempts < 2 {
		t.Fatalf("expected retries before giving up, got %d attempt(s)", attempts)
	}
}

func TestRetrySchemaLockTimeoutReturnsNonLockErrorsImmediately(t *testing.T) {
	attempts := 0
	err := retrySchemaLockTimeoutValue(t, func(ctx context.Context) error {
		attempts++
		return errors.New("syntax error")
	}, time.Second, time.Millisecond)
	if err == nil || attempts != 1 {
		t.Fatalf("expected immediate non-lock failure, got attempts=%d err=%v", attempts, err)
	}
}

func TestRetrySchemaLockTimeoutHonorsContextCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	attempts, err := retrySchemaLockTimeout(ctx, func(ctx context.Context) error {
		return lockTimeoutErr()
	}, time.Second, 50*time.Millisecond)
	if err == nil || attempts != 1 {
		t.Fatalf("expected canceled context to stop after first lock timeout, got attempts=%d err=%v", attempts, err)
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context cancellation in error, got %v", err)
	}
}

// retrySchemaLockTimeoutValue keeps the test call site readable while asserting
// that the retry helper is the single place implementing lock-timeout backoff.
func retrySchemaLockTimeoutValue(t *testing.T, exec func(context.Context) error, budget, interval time.Duration) error {
	t.Helper()
	_, err := retrySchemaLockTimeout(context.Background(), exec, budget, interval)
	return err
}
