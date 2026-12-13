package server

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gitlane/internal/actions"
	"gitlane/internal/gitx"
	"gitlane/internal/model"
)

const maxWriteBody = 64 * 1024

var mimeTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".ttf":   "font/ttf",
	".map":   "application/json",
}

type Options struct {
	Repo        string
	Host        string
	Port        int
	UIDir       string
	MonacoDir   string
	IdleTimeout time.Duration
}

type Server struct {
	host        string
	port        int
	repo        string
	uiDir       string
	monacoDir   string
	csrf        string
	http        *http.Server
	listener    net.Listener
	idleTimeout time.Duration
	lastActive  atomic.Int64
	done        chan struct{}
	closeOnce   sync.Once
	URL         string
}

func NewCSRFToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func FormatListenURL(host string, port int) string {
	return "http://" + net.JoinHostPort(host, strconv.Itoa(port)) + "/"
}

func Listen(options Options) (*Server, error) {
	token, err := NewCSRFToken()
	if err != nil {
		return nil, err
	}
	host := options.Host
	if host == "" {
		host = "127.0.0.1"
	}
	s := &Server{
		host: host, port: options.Port, repo: options.Repo,
		uiDir: options.UIDir, monacoDir: options.MonacoDir, csrf: token,
		idleTimeout: options.IdleTimeout, done: make(chan struct{}),
	}
	s.touch()
	listener, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(s.port)))
	if err != nil {
		return nil, err
	}
	s.listener = listener
	if tcp, ok := listener.Addr().(*net.TCPAddr); ok {
		s.port = tcp.Port
	}
	s.URL = FormatListenURL(host, s.port)
	s.http = &http.Server{Handler: s}
	go func() {
		_ = s.http.Serve(listener)
	}()
	if s.idleTimeout > 0 {
		go s.watchIdle()
	}
	return s, nil
}

func (s *Server) Port() int    { return s.port }
func (s *Server) Host() string { return s.host }
func (s *Server) Repo() string { return s.repo }
func (s *Server) CSRF() string { return s.csrf }

// Done closes when the server shuts down, including after an idle timeout.
func (s *Server) Done() <-chan struct{} { return s.done }

func (s *Server) Close() error {
	var err error
	s.closeOnce.Do(func() {
		close(s.done)
		if s.http != nil {
			err = s.http.Close()
		}
	})
	return err
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.touch()
	path := r.URL.Path
	if strings.HasPrefix(path, "/api/") {
		s.handleAPI(w, r)
		return
	}
	if strings.HasPrefix(path, "/vendor/monaco/") {
		rel := strings.TrimPrefix(path, "/vendor/monaco/")
		s.serveVendor(w, rel)
		return
	}
	if path == "/" || path == "/index.html" {
		html, err := os.ReadFile(filepath.Join(s.uiDir, "index.html"))
		if err != nil {
			http.Error(w, "Gitlane UI not found. Run npm run build.", http.StatusInternalServerError)
			return
		}
		body := strings.ReplaceAll(string(html), "%%CSRF_TOKEN%%", s.csrf)
		writeBody(w, http.StatusOK, []byte(body), "text/html; charset=utf-8", "no-store")
		return
	}
	rel := strings.TrimLeft(path, "/")
	if filePath, ok := safeJoin(s.uiDir, rel); ok {
		if info, err := os.Stat(filePath); err == nil && info.Mode().IsRegular() {
			s.serveFile(w, filePath)
			return
		}
	}
	writeBody(w, http.StatusNotFound, []byte("Not found"), "text/plain; charset=utf-8", "")
}

func (s *Server) touch() {
	s.lastActive.Store(time.Now().UnixNano())
}

func (s *Server) watchIdle() {
	for {
		idleFor := time.Since(time.Unix(0, s.lastActive.Load()))
		remaining := s.idleTimeout - idleFor
		if remaining <= 0 {
			_ = s.Close()
			return
		}
		timer := time.NewTimer(remaining)
		select {
		case <-timer.C:
		case <-s.done:
			timer.Stop()
			return
		}
	}
}

func (s *Server) serveVendor(w http.ResponseWriter, rel string) {
	if s.monacoDir == "" {
		writeBody(w, http.StatusNotFound, []byte("Not found"), "text/plain; charset=utf-8", "")
		return
	}
	filePath, ok := safeJoin(s.monacoDir, rel)
	if !ok {
		writeBody(w, http.StatusNotFound, []byte("Not found"), "text/plain; charset=utf-8", "")
		return
	}
	if info, err := os.Stat(filePath); err != nil || !info.Mode().IsRegular() {
		writeBody(w, http.StatusNotFound, []byte("Not found"), "text/plain; charset=utf-8", "")
		return
	}
	s.serveFile(w, filePath)
}

func (s *Server) serveFile(w http.ResponseWriter, filePath string) {
	info, err := os.Stat(filePath)
	if err != nil || !info.Mode().IsRegular() {
		writeBody(w, http.StatusNotFound, []byte("Not found"), "text/plain; charset=utf-8", "")
		return
	}
	ext := strings.ToLower(filepath.Ext(filePath))
	contentType := mimeTypes[ext]
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	cache := "public, max-age=3600"
	if ext == ".html" || ext == ".js" || ext == ".css" {
		cache = "no-store"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.Header().Set("Cache-Control", cache)
	w.WriteHeader(http.StatusOK)
	file, err := os.Open(filePath)
	if err != nil {
		return
	}
	defer file.Close()
	_, _ = io.Copy(w, file)
}

func safeJoin(root, rel string) (string, bool) {
	if rel == "" {
		return "", false
	}
	resolved := filepath.Join(root, filepath.FromSlash(rel))
	absResolved, err := filepath.Abs(resolved)
	if err != nil {
		return "", false
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", false
	}
	if absResolved != absRoot && !strings.HasPrefix(absResolved, absRoot+string(filepath.Separator)) {
		return "", false
	}
	return absResolved, true
}

type healthResponse struct {
	OK     bool `json:"ok"`
	VSCode bool `json:"vscode"`
	model.RepoInfo
}

func (s *Server) handleAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		data, found, err := s.handleGet(r.URL)
		if err != nil {
			s.sendJSON(w, gitx.StatusOf(err), map[string]string{"error": gitx.MessageOf(err)})
			return
		}
		if found {
			s.sendJSON(w, http.StatusOK, data)
			return
		}
	}
	if r.Method == http.MethodPost && r.URL.Path == "/api/action" {
		if ok, message := mutationAllowed(r, s.csrf, s.host, s.port); !ok {
			s.sendJSON(w, http.StatusForbidden, map[string]string{"error": message})
			return
		}
		body, err := readBody(r)
		if err != nil {
			var tooLarge *bodyTooLarge
			if errors.As(err, &tooLarge) {
				s.sendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Request body too large"})
				return
			}
			s.sendJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid JSON body"})
			return
		}
		action, _ := body["action"].(string)
		if action == "" {
			s.sendJSON(w, http.StatusBadRequest, map[string]string{"error": "action is required"})
			return
		}
		info, err := actions.RunAction(s.repo, action, actions.Params(body))
		if err != nil {
			s.sendJSON(w, gitx.StatusOf(err), map[string]string{"error": gitx.MessageOf(err)})
			return
		}
		s.sendJSON(w, http.StatusOK, info)
		return
	}
	s.sendJSON(w, http.StatusNotFound, map[string]string{
		"error": fmt.Sprintf("Unknown API route: %s %s", r.Method, r.URL.Path),
	})
}

func (s *Server) handleGet(u *url.URL) (any, bool, error) {
	route := u.Path
	q := u.Query()
	switch route {
	case "/api/health":
		info, err := gitx.GetRepoInfo(s.repo)
		if err != nil {
			return nil, true, err
		}
		return healthResponse{OK: true, VSCode: false, RepoInfo: info}, true, nil
	case "/api/commits":
		maxCommits, _ := strconv.Atoi(q.Get("max"))
		branches := []string{}
		if raw := q.Get("branches"); raw != "" {
			for _, b := range strings.Split(raw, ",") {
				if b != "" {
					branches = append(branches, b)
				}
			}
		}
		result, err := gitx.GetCommits(s.repo, gitx.CommitsOptions{
			MaxCommits:         maxCommits,
			Branches:           branches,
			ShowRemoteBranches: q.Get("remotes") != "0",
			ShowStashes:        q.Get("stashes") != "0",
			ShowTags:           q.Get("tags") != "0",
		})
		if err != nil {
			return nil, true, err
		}
		return result, true, nil
	case "/api/tag":
		details, err := gitx.GetTagDetails(s.repo, q.Get("name"))
		if err != nil {
			return nil, true, err
		}
		return details, true, nil
	case "/api/details":
		details, err := gitx.GetCommitDetails(s.repo, q.Get("hash"))
		if err != nil {
			return nil, true, err
		}
		return details, true, nil
	case "/api/compare":
		compare, err := gitx.GetCommitComparison(s.repo, q.Get("from"), q.Get("to"))
		if err != nil {
			return nil, true, err
		}
		return compare, true, nil
	case "/api/file":
		rev := q.Get("rev")
		filePath := q.Get("path")
		content, err := gitx.GetFileAtRevision(s.repo, rev, filePath)
		if err != nil {
			return nil, true, err
		}
		if rev == "" {
			rev = model.Uncommitted
		}
		return map[string]string{"rev": rev, "path": filePath, "content": content}, true, nil
	case "/api/diff":
		status := q.Get("status")
		if status == "" {
			status = "M"
		}
		sides, err := gitx.GetFileDiffSides(
			s.repo, status, q.Get("from"), q.Get("to"),
			q.Get("oldPath"), q.Get("newPath"), q.Get("path"),
		)
		if err != nil {
			return nil, true, err
		}
		return sides, true, nil
	}
	return nil, false, nil
}

func (s *Server) sendJSON(w http.ResponseWriter, status int, value any) {
	var buf strings.Builder
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	body := strings.TrimSuffix(buf.String(), "\n")
	writeBody(w, status, []byte(body), "application/json; charset=utf-8", "no-store")
}

func writeBody(w http.ResponseWriter, status int, body []byte, contentType, cacheControl string) {
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	if cacheControl != "" {
		w.Header().Set("Cache-Control", cacheControl)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

type bodyTooLarge struct{}

func (e *bodyTooLarge) Error() string { return "request body too large" }

func readBody(r *http.Request) (map[string]any, error) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxWriteBody+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxWriteBody {
		return nil, &bodyTooLarge{}
	}
	if len(raw) == 0 {
		return map[string]any{}, nil
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, err
	}
	if body == nil {
		body = map[string]any{}
	}
	return body, nil
}

func allowedWriteOrigins(host string, port int) map[string]bool {
	origins := map[string]bool{}
	if host == "" || port == 0 {
		return origins
	}
	origins[strings.TrimSuffix(FormatListenURL(host, port), "/")] = true
	switch host {
	case "0.0.0.0", "::", "127.0.0.1", "localhost", "::1":
		origins["http://127.0.0.1:"+strconv.Itoa(port)] = true
		origins["http://localhost:"+strconv.Itoa(port)] = true
		origins["http://[::1]:"+strconv.Itoa(port)] = true
	}
	return origins
}

func mutationAllowed(r *http.Request, csrf, host string, port int) (bool, string) {
	contentType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0]))
	if contentType != "application/json" {
		return false, "Write requests must use Content-Type: application/json"
	}
	if strings.ToLower(r.Header.Get("Sec-Fetch-Site")) == "cross-site" {
		return false, "Cross-origin write rejected"
	}
	token := r.Header.Get("X-Gitlane-Token")
	if csrf == "" || subtle.ConstantTimeCompare([]byte(token), []byte(csrf)) != 1 {
		return false, "Invalid CSRF token"
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		if _, err := url.Parse(origin); err != nil {
			return false, "Invalid Origin"
		}
		if !allowedWriteOrigins(host, port)[origin] {
			return false, "Cross-origin write rejected"
		}
	}
	return true, ""
}
