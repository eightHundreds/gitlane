package actions

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"gitlane/internal/gitx"
)

func runGit(t *testing.T, repo string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = repo
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func newRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	runGit(t, repo, "init")
	runGit(t, repo, "symbolic-ref", "HEAD", "refs/heads/main")
	runGit(t, repo, "config", "user.name", "Fixture User")
	runGit(t, repo, "config", "user.email", "fixture@example.com")
	runGit(t, repo, "config", "commit.gpgsign", "false")
	runGit(t, repo, "config", "tag.gpgsign", "false")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "add", "a.txt")
	runGit(t, repo, "commit", "-m", "one")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "commit", "-am", "two")
	return repo
}

func TestBranchLifecycle(t *testing.T) {
	repo := newRepo(t)
	head := runGit(t, repo, "rev-parse", "HEAD")

	info, err := CreateBranch(repo, Params{"name": "topic", "commitHash": head})
	if err != nil {
		t.Fatal(err)
	}
	if info.Branch == nil || *info.Branch != "main" {
		t.Fatalf("branch = %v", info.Branch)
	}
	if _, err := CreateBranch(repo, Params{"name": "topic", "commitHash": head}); err == nil {
		t.Fatal("duplicate branch should fail")
	}
	if _, err := RenameBranch(repo, Params{"oldName": "topic", "newName": "topic2"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Checkout(repo, Params{"target": "topic2"}); err != nil {
		t.Fatal(err)
	}
	info, err = gitx.GetRepoInfo(repo)
	if err != nil {
		t.Fatal(err)
	}
	if info.Branch == nil || *info.Branch != "topic2" {
		t.Fatalf("checked out branch = %v", info.Branch)
	}
	if _, err := Checkout(repo, Params{"target": "main"}); err != nil {
		t.Fatal(err)
	}
	if _, err := DeleteBranch(repo, Params{"name": "topic2", "force": true}); err != nil {
		t.Fatal(err)
	}
	if _, err := DeleteBranch(repo, Params{"name": "-bad"}); err == nil {
		t.Fatal("invalid branch name should fail")
	}
}

func TestStashApplyAndDrop(t *testing.T) {
	repo := newRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := StashPush(repo, Params{"includeUntracked": true, "message": "wip"}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(repo, "a.txt")); string(data) != "two\n" {
		t.Fatalf("working tree should be clean after stash, got %q", data)
	}
	if _, err := StashApply(repo, Params{}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(repo, "a.txt")); string(data) != "dirty\n" {
		t.Fatalf("stash apply should restore content, got %q", data)
	}
	if _, err := StashDrop(repo, Params{}); err != nil {
		t.Fatal(err)
	}
	if out := runGit(t, repo, "stash", "list"); out != "" {
		t.Fatalf("stash should be dropped, got %q", out)
	}
}

func TestResetTagAndClean(t *testing.T) {
	repo := newRepo(t)
	first := runGit(t, repo, "rev-parse", "HEAD~1")
	if _, err := AddTag(repo, Params{"name": "v1", "hash": first, "annotated": true, "message": "v1"}); err != nil {
		t.Fatal(err)
	}
	details := runGit(t, repo, "cat-file", "-t", "refs/tags/v1")
	if details != "tag" {
		t.Fatalf("tag type = %s", details)
	}
	if _, err := DeleteTag(repo, Params{"name": "v1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := ResetTo(repo, Params{"hash": first, "mode": "hard"}); err != nil {
		t.Fatal(err)
	}
	if head := runGit(t, repo, "rev-parse", "HEAD"); head != first {
		t.Fatalf("reset head = %s, want %s", head, first)
	}
	if err := os.WriteFile(filepath.Join(repo, "untracked.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := CleanUntracked(repo, Params{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(repo, "untracked.txt")); !os.IsNotExist(err) {
		t.Fatal("clean should remove untracked files")
	}
}

func TestActionValidation(t *testing.T) {
	repo := newRepo(t)
	if _, err := RunAction(repo, "nope", nil); err == nil {
		t.Fatal("unknown action should fail")
	}
	if _, err := Checkout(repo, Params{"target": "--help"}); err == nil {
		t.Fatal("option-looking refs must be rejected")
	}
	if _, err := CreateBranch(repo, Params{"name": "x", "commitHash": "*"}); err == nil {
		t.Fatal("uncommitted sentinel is not a commit hash")
	}
	info, err := RunAction(repo, "resetUncommitted", Params{"mode": "hard"})
	if err != nil {
		t.Fatal(err)
	}
	if info.Repo == "" {
		t.Fatal("action should return repo info")
	}
}
