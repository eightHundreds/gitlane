package main

import (
	"testing"
	"time"
)

func TestParseIdleTimeout(t *testing.T) {
	options, err := parseArgs([]string{"--idle-timeout", "45m", "/tmp/repo"})
	if err != nil {
		t.Fatal(err)
	}
	if options.idleTimeout != 45*time.Minute {
		t.Fatalf("idleTimeout = %s", options.idleTimeout)
	}
	if options.repo != "/tmp/repo" {
		t.Fatalf("repo = %q", options.repo)
	}
}

func TestRejectsInvalidIdleTimeout(t *testing.T) {
	for _, value := range []string{"nope", "-1s"} {
		if _, err := parseArgs([]string{"--idle-timeout", value, "/tmp/repo"}); err == nil {
			t.Fatalf("--idle-timeout %s should fail", value)
		}
	}
}
