package gitx

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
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

type fixture struct {
	repo    string
	initial string
	feature string
	mainTip string
	merge   string
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	repo := t.TempDir()
	runGit(t, repo, "init")
	runGit(t, repo, "symbolic-ref", "HEAD", "refs/heads/main")
	runGit(t, repo, "config", "user.name", "Fixture User")
	runGit(t, repo, "config", "user.email", "fixture@example.com")
	runGit(t, repo, "config", "commit.gpgsign", "false")
	runGit(t, repo, "config", "tag.gpgsign", "false")
	runGit(t, repo, "config", "init.defaultBranch", "main")

	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("hello world\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "add", "README.md")
	runGit(t, repo, "commit", "-m", "initial commit")
	initial := runGit(t, repo, "rev-parse", "HEAD")

	runGit(t, repo, "checkout", "-b", "feature")
	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("hello feature\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "feature.txt"), []byte("feature file contents v1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "add", "README.md", "feature.txt")
	runGit(t, repo, "commit", "-m", "add feature work")
	feature := runGit(t, repo, "rev-parse", "HEAD")

	runGit(t, repo, "checkout", "main")
	if err := os.WriteFile(filepath.Join(repo, "main-only.txt"), []byte("on main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "add", "main-only.txt")
	runGit(t, repo, "commit", "-m", "main continuation")
	mainTip := runGit(t, repo, "rev-parse", "HEAD")

	runGit(t, repo, "merge", "--no-ff", "feature", "-m", "merge feature into main")
	merge := runGit(t, repo, "rev-parse", "HEAD")

	runGit(t, repo, "tag", "-a", "v1.0", "-m", "release 1.0")
	runGit(t, repo, "remote", "add", "origin", "https://example.com/fixture.git")
	runGit(t, repo, "update-ref", "refs/remotes/origin/main", merge)

	if err := os.WriteFile(filepath.Join(repo, "uncommitted.txt"), []byte("dirty payload\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return fixture{repo: repo, initial: initial, feature: feature, mainTip: mainTip, merge: merge}
}

func TestResolveRepoAndInfo(t *testing.T) {
	fx := newFixture(t)
	resolved, err := ResolveRepo(fx.repo)
	if err != nil {
		t.Fatal(err)
	}
	if resolved == "" || !strings.HasSuffix(resolved, filepath.Base(fx.repo)) {
		t.Fatalf("unexpected resolved path %q", resolved)
	}
	info, err := GetRepoInfo(fx.repo)
	if err != nil {
		t.Fatal(err)
	}
	if info.Head == nil || *info.Head != fx.merge {
		t.Fatalf("head = %v, want %s", info.Head, fx.merge)
	}
	if info.Branch == nil || *info.Branch != "main" {
		t.Fatalf("branch = %v", info.Branch)
	}
	if info.Detached {
		t.Fatal("fixture should be on a branch")
	}
	if info.Uncommitted != 1 {
		t.Fatalf("uncommitted = %d, want 1", info.Uncommitted)
	}
}

func TestGetCommitsAttachesRefsAndUncommittedRow(t *testing.T) {
	fx := newFixture(t)
	result, err := GetCommits(fx.repo, CommitsOptions{MaxCommits: 50, ShowTags: true, ShowRemoteBranches: true, ShowStashes: true})
	if err != nil {
		t.Fatal(err)
	}
	if result.Head == nil || *result.Head != fx.merge {
		t.Fatalf("head = %v", result.Head)
	}
	haveMain, haveFeature := false, false
	for _, branch := range result.Branches {
		if branch == "main" {
			haveMain = true
		}
		if branch == "feature" {
			haveFeature = true
		}
	}
	if !haveMain || !haveFeature {
		t.Fatalf("branches = %v", result.Branches)
	}
	if len(result.Remotes) != 1 || result.Remotes[0] != "origin" {
		t.Fatalf("remotes = %v", result.Remotes)
	}
	if len(result.Commits) < 5 {
		t.Fatalf("expected at least 5 rows, got %d", len(result.Commits))
	}
	row := result.Commits[0]
	if row.Hash != "*" || row.UncommittedCount == nil || *row.UncommittedCount != 1 {
		t.Fatalf("first row should be the uncommitted node: %+v", row)
	}
	if len(row.Parents) != 1 || row.Parents[0] != fx.merge {
		t.Fatalf("uncommitted parents = %v", row.Parents)
	}
	merge := result.Commits[1]
	if merge.Hash != fx.merge {
		t.Fatalf("second row = %s", merge.Hash)
	}
	if len(merge.Heads) != 1 || merge.Heads[0] != "main" {
		t.Fatalf("merge heads = %v", merge.Heads)
	}
	foundTag := false
	for _, tag := range merge.Tags {
		if tag.Name == "v1.0" && tag.Annotated {
			foundTag = true
		}
	}
	if !foundTag {
		t.Fatalf("merge tags = %v", merge.Tags)
	}
	foundRemote := false
	for _, remote := range merge.Remotes {
		if remote.Name == "origin/main" && remote.Remote != nil && *remote.Remote == "origin" {
			foundRemote = true
		}
	}
	if !foundRemote {
		t.Fatalf("merge remotes = %v", merge.Remotes)
	}
	if len(result.Layout.Vertices) != len(result.Commits) {
		t.Fatal("layout vertex count mismatch")
	}
	if result.MoreCommitsAvailable {
		t.Fatal("small fixture should not report more commits available")
	}
}

func TestGetCommitsFiltersAndStashes(t *testing.T) {
	fx := newFixture(t)
	runGit(t, fx.repo, "stash", "push", "-u", "-m", "wip")
	withStash, err := GetCommits(fx.repo, CommitsOptions{MaxCommits: 50, ShowStashes: true, ShowTags: true, ShowRemoteBranches: true})
	if err != nil {
		t.Fatal(err)
	}
	hasStash := false
	for _, c := range withStash.Commits {
		if c.Stash != nil {
			hasStash = true
			if c.Stash.BaseHash == nil || *c.Stash.BaseHash != fx.merge {
				t.Fatalf("stash base = %v", c.Stash.BaseHash)
			}
		}
	}
	if !hasStash {
		t.Fatal("expected a stash row")
	}

	withoutStash, err := GetCommits(fx.repo, CommitsOptions{MaxCommits: 50, ShowStashes: false, ShowTags: true, ShowRemoteBranches: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range withoutStash.Commits {
		if c.Stash != nil {
			t.Fatal("stash row should be hidden")
		}
	}

	filtered, err := GetCommits(fx.repo, CommitsOptions{MaxCommits: 50, Branches: []string{"feature"}, ShowRemoteBranches: false, ShowTags: false, ShowStashes: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range filtered.Commits {
		if c.Hash == fx.mainTip {
			t.Fatal("main-only commit should be excluded by the branch filter")
		}
	}
	for _, c := range filtered.Commits {
		if len(c.Remotes) != 0 || len(c.Tags) != 0 {
			t.Fatalf("refs should be hidden: %+v", c)
		}
	}
}

func TestCommitDetailsAndFileChanges(t *testing.T) {
	fx := newFixture(t)
	details, err := GetCommitDetails(fx.repo, fx.feature)
	if err != nil {
		t.Fatal(err)
	}
	if details.Hash != fx.feature || len(details.Parents) != 1 || details.Parents[0] != fx.initial {
		t.Fatalf("unexpected details header: %+v", details)
	}
	if details.FromHash == nil || *details.FromHash != fx.initial {
		t.Fatalf("fromHash = %v", details.FromHash)
	}
	byPath := map[string]struct {
		kind      string
		additions int
	}{
		"README.md":   {"M", 1},
		"feature.txt": {"A", 1},
	}
	for _, change := range details.FileChanges {
		want, ok := byPath[change.NewFilePath]
		if !ok {
			continue
		}
		if change.Type != want.kind {
			t.Fatalf("%s type = %s", change.NewFilePath, change.Type)
		}
		if change.Additions == nil || *change.Additions != want.additions {
			t.Fatalf("%s additions = %v", change.NewFilePath, change.Additions)
		}
	}

	uncommitted, err := GetCommitDetails(fx.repo, "*")
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, change := range uncommitted.FileChanges {
		if change.NewFilePath == "uncommitted.txt" && change.Type == "U" {
			found = true
		}
	}
	if !found {
		t.Fatalf("uncommitted file change missing: %+v", uncommitted.FileChanges)
	}
	if uncommitted.FromHash == nil || *uncommitted.FromHash != fx.merge {
		t.Fatalf("uncommitted fromHash = %v", uncommitted.FromHash)
	}
}

func TestComparisonFileAndDiff(t *testing.T) {
	fx := newFixture(t)
	compare, err := GetCommitComparison(fx.repo, fx.initial, fx.merge)
	if err != nil {
		t.Fatal(err)
	}
	if len(compare.FileChanges) != 3 {
		t.Fatalf("expected README + feature.txt + main-only.txt, got %+v", compare.FileChanges)
	}

	content, err := GetFileAtRevision(fx.repo, fx.feature, "README.md")
	if err != nil {
		t.Fatal(err)
	}
	if content != "hello feature\n" {
		t.Fatalf("content = %q", content)
	}
	missing, err := GetFileAtRevision(fx.repo, fx.feature, "main-only.txt")
	if err != nil {
		t.Fatal(err)
	}
	if missing != "" {
		t.Fatalf("missing file should read empty, got %q", missing)
	}
	if _, err := GetFileAtRevision(fx.repo, fx.feature, "../outside"); err == nil {
		t.Fatal("path outside the repository must be rejected")
	}
	working, err := GetFileAtRevision(fx.repo, "", "uncommitted.txt")
	if err != nil {
		t.Fatal(err)
	}
	if working != "dirty payload\n" {
		t.Fatalf("working tree content = %q", working)
	}

	sides, err := GetFileDiffSides(fx.repo, "M", fx.initial, fx.feature, "README.md", "README.md", "")
	if err != nil {
		t.Fatal(err)
	}
	if sides.Left.Content != "hello world\n" || sides.Right.Content != "hello feature\n" {
		t.Fatalf("diff sides = %+v", sides)
	}
	addSides, err := GetFileDiffSides(fx.repo, "A", fx.initial, fx.feature, "feature.txt", "feature.txt", "")
	if err != nil {
		t.Fatal(err)
	}
	if addSides.Left.Content != "" || addSides.Right.Content == "" {
		t.Fatalf("add diff sides = %+v", addSides)
	}
}

func TestTagDetails(t *testing.T) {
	fx := newFixture(t)
	annotated, err := GetTagDetails(fx.repo, "v1.0")
	if err != nil {
		t.Fatal(err)
	}
	if !annotated.Annotated || annotated.Tagger != "Fixture User" || annotated.CommitHash != fx.merge {
		t.Fatalf("annotated tag = %+v", annotated)
	}
	if annotated.Message != "release 1.0" {
		t.Fatalf("tag message = %q", annotated.Message)
	}
	runGit(t, fx.repo, "tag", "light", fx.initial)
	light, err := GetTagDetails(fx.repo, "light")
	if err != nil {
		t.Fatal(err)
	}
	if light.Annotated || light.CommitHash != fx.initial || light.TagHash != fx.initial {
		t.Fatalf("lightweight tag = %+v", light)
	}
	if _, err := GetTagDetails(fx.repo, "nope"); err == nil {
		t.Fatal("missing tag should error")
	}
	if _, err := GetTagDetails(fx.repo, "-bad"); err == nil {
		t.Fatal("invalid tag name should error")
	}
}

func TestEmptyRepo(t *testing.T) {
	repo := t.TempDir()
	runGit(t, repo, "init")
	runGit(t, repo, "symbolic-ref", "HEAD", "refs/heads/main")
	result, err := GetCommits(repo, CommitsOptions{MaxCommits: 50, ShowTags: true, ShowRemoteBranches: true, ShowStashes: true})
	if err != nil {
		t.Fatal(err)
	}
	if result.Head != nil {
		t.Fatalf("head = %v", result.Head)
	}
	if result.Branch == nil || *result.Branch != "main" {
		t.Fatalf("branch = %v", result.Branch)
	}
	if len(result.Commits) != 0 {
		t.Fatalf("empty repo should have no commits: %+v", result.Commits)
	}
	details, err := GetCommitDetails(repo, "*")
	if err != nil {
		t.Fatal(err)
	}
	if details.Body != "Working tree (no commits yet)" || details.FromHash != nil {
		t.Fatalf("unborn details = %+v", details)
	}
}
