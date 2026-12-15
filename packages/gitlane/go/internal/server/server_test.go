package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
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
	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "add", "README.md")
	runGit(t, repo, "commit", "-m", "initial")
	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("hello again\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return repo
}

func packageRoot() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", ".."))
}

func start(t *testing.T, repo string) *Server {
	t.Helper()
	root := packageRoot()
	listening, err := Listen(Options{
		Repo:      repo,
		Host:      "127.0.0.1",
		Port:      0,
		UIDir:     filepath.Join(root, "dist", "ui"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listening.Close() })
	return listening
}

func startWithIdleTimeout(t *testing.T, repo string, idleTimeout time.Duration) *Server {
	t.Helper()
	root := packageRoot()
	listening, err := Listen(Options{
		Repo:        repo,
		Host:        "127.0.0.1",
		Port:        0,
		UIDir:       filepath.Join(root, "dist", "ui"),
		IdleTimeout: idleTimeout,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listening.Close() })
	return listening
}

type response struct {
	status  int
	body    []byte
	headers http.Header
}

func request(t *testing.T, method, url string, body string, headers map[string]string) response {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response{status: res.StatusCode, body: data, headers: res.Header}
}

func decode(t *testing.T, data []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("invalid JSON: %v\n%s", err, data)
	}
	return out
}

func TestHealthAndCommits(t *testing.T) {
	repo := newRepo(t)
	listening := start(t, repo)
	health := decode(t, request(t, http.MethodGet, listening.URL+"api/health", "", nil).body)
	if health["ok"] != true || health["repo"] != repo || health["branch"] != "main" {
		t.Fatalf("health = %v", health)
	}
	if health["uncommitted"].(float64) != 1 {
		t.Fatalf("uncommitted = %v", health["uncommitted"])
	}

	commits := decode(t, request(t, http.MethodGet, listening.URL+"api/commits?max=10&remotes=0&tags=0&stashes=0", "", nil).body)
	if commits["repo"] != repo {
		t.Fatalf("commits repo = %v", commits["repo"])
	}
	list := commits["commits"].([]any)
	if len(list) != 2 {
		t.Fatalf("rows = %d", len(list))
	}
	if list[0].(map[string]any)["hash"] != "*" {
		t.Fatal("first row should be the uncommitted node")
	}
	layout := commits["layout"].(map[string]any)
	if layout["laneCount"].(float64) < 1 || len(layout["vertices"].([]any)) != len(list) {
		t.Fatalf("layout = %v", layout)
	}
}

func TestMutationGate(t *testing.T) {
	repo := newRepo(t)
	listening := start(t, repo)
	actionURL := listening.URL + "api/action"
	body := `{"action":"resetUncommitted","mode":"hard"}`

	bad := request(t, http.MethodPost, actionURL, body, map[string]string{"Content-Type": "application/json"})
	if bad.status != http.StatusForbidden {
		t.Fatalf("missing token status = %d", bad.status)
	}
	bad = request(t, http.MethodPost, actionURL, body, map[string]string{
		"Content-Type": "application/json", "X-Gitlane-Token": "wrong",
	})
	if bad.status != http.StatusForbidden {
		t.Fatalf("wrong token status = %d", bad.status)
	}
	bad = request(t, http.MethodPost, actionURL, body, map[string]string{
		"Content-Type": "text/plain", "X-Gitlane-Token": listening.CSRF(),
	})
	if bad.status != http.StatusForbidden {
		t.Fatalf("wrong content type status = %d", bad.status)
	}
	bad = request(t, http.MethodPost, actionURL, body, map[string]string{
		"Content-Type": "application/json", "X-Gitlane-Token": listening.CSRF(),
		"Origin": "http://evil.example:1234",
	})
	if bad.status != http.StatusForbidden {
		t.Fatalf("bad origin status = %d", bad.status)
	}
	bad = request(t, http.MethodPost, actionURL, body, map[string]string{
		"Content-Type": "application/json", "X-Gitlane-Token": listening.CSRF(),
		"Sec-Fetch-Site": "cross-site",
	})
	if bad.status != http.StatusForbidden {
		t.Fatalf("cross-site status = %d", bad.status)
	}

	good := request(t, http.MethodPost, actionURL, body, map[string]string{
		"Content-Type": "application/json; charset=utf-8", "X-Gitlane-Token": listening.CSRF(),
		"Origin": "http://127.0.0.1:" + strconv.Itoa(listening.Port()),
	})
	if good.status != http.StatusOK {
		t.Fatalf("good action status = %d: %s", good.status, good.body)
	}
	info := decode(t, good.body)
	if info["repo"] != repo || info["uncommitted"].(float64) != 0 {
		t.Fatalf("action response = %v", info)
	}
}

func TestBodyLimitAndUnknownRoutes(t *testing.T) {
	repo := newRepo(t)
	listening := start(t, repo)
	massive := `{"action":"resetUncommitted","pad":"` + strings.Repeat("x", maxWriteBody) + `"}`
	tooLarge := request(t, http.MethodPost, listening.URL+"api/action", massive, map[string]string{
		"Content-Type": "application/json", "X-Gitlane-Token": listening.CSRF(),
	})
	if tooLarge.status != http.StatusRequestEntityTooLarge {
		t.Fatalf("body limit status = %d", tooLarge.status)
	}
	unknown := request(t, http.MethodGet, listening.URL+"api/nope", "", nil)
	if unknown.status != http.StatusNotFound || !strings.Contains(string(unknown.body), "Unknown API route") {
		t.Fatalf("unknown route = %d %s", unknown.status, unknown.body)
	}
	badJSON := request(t, http.MethodPost, listening.URL+"api/action", "{", map[string]string{
		"Content-Type": "application/json", "X-Gitlane-Token": listening.CSRF(),
	})
	if badJSON.status != http.StatusBadRequest {
		t.Fatalf("bad JSON status = %d", badJSON.status)
	}
}

func TestStaticAndNoVendorMonaco(t *testing.T) {
	root := packageRoot()
	if _, err := os.Stat(filepath.Join(root, "dist", "ui", "index.html")); err != nil {
		t.Skip("UI is not built; run npm run build")
	}
	listening := start(t, newRepo(t))
	index := request(t, http.MethodGet, listening.URL, "", nil)
	if index.status != http.StatusOK {
		t.Fatalf("index status = %d", index.status)
	}
	if !bytes.Contains(index.body, []byte("csrf-token")) || !bytes.Contains(index.body, []byte(listening.CSRF())) {
		t.Fatal("index should carry the CSRF token")
	}
	for _, cdn := range []string{
		"cdn.jsdelivr.net/npm/monaco-editor@",
		"registry.npmmirror.com/monaco-editor/",
		"cdn.bootcdn.net/ajax/libs/monaco-editor/",
		"unpkg.com/monaco-editor@",
		"cdnjs.cloudflare.com/ajax/libs/monaco-editor/",
	} {
		if !bytes.Contains(index.body, []byte(cdn)) {
			t.Fatalf("index should list CDN fallback %s", cdn)
		}
	}
	monaco := request(t, http.MethodGet, listening.URL+"vendor/monaco/vs/loader.js", "", nil)
	if monaco.status != http.StatusNotFound {
		t.Fatalf("local monaco status = %d, want 404", monaco.status)
	}
	traversal := request(t, http.MethodGet, listening.URL+"../package.json", "", nil)
	if traversal.status != http.StatusNotFound {
		t.Fatalf("traversal status = %d", traversal.status)
	}
}

func TestIdleTimeout(t *testing.T) {
	repo := newRepo(t)
	listening := startWithIdleTimeout(t, repo, 700*time.Millisecond)

	time.Sleep(300 * time.Millisecond)
	if health := request(t, http.MethodGet, listening.URL+"api/health", "", nil); health.status != http.StatusOK {
		t.Fatalf("health status = %d", health.status)
	}
	time.Sleep(300 * time.Millisecond)
	if health := request(t, http.MethodGet, listening.URL+"api/health", "", nil); health.status != http.StatusOK {
		t.Fatalf("request should refresh the idle timer, health status = %d", health.status)
	}
	select {
	case <-listening.Done():
		t.Fatal("server exited while requests were still active")
	default:
	}

	select {
	case <-listening.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("server did not exit after the idle timeout")
	}
	if res, err := http.Get(listening.URL + "api/health"); err == nil {
		res.Body.Close()
		t.Fatal("idle server still accepts connections")
	}
}
