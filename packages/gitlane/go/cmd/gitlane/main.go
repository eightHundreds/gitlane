package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"gitlane/internal/gitx"
	"gitlane/internal/server"
)

type cliOptions struct {
	repo        string
	port        int
	host        string
	open        bool
	help        bool
	json        bool
	resolve     string
	info        string
	uiDir       string
	monacoDir   string
	idleTimeout time.Duration
}

func parseArgs(argv []string) (cliOptions, error) {
	options := cliOptions{port: 3840, host: "127.0.0.1", open: true}
	positional := ""
	for i := 0; i < len(argv); i++ {
		arg := argv[i]
		switch arg {
		case "--port", "-p":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for %s", arg)
			}
			port, err := strconv.Atoi(argv[i])
			if err != nil || port < 0 {
				return options, fmt.Errorf("invalid port: %s", argv[i])
			}
			options.port = port
		case "--host":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for --host")
			}
			options.host = argv[i]
		case "--no-open":
			options.open = false
		case "--repo", "-r":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for %s", arg)
			}
			options.repo = argv[i]
		case "--json":
			options.json = true
		case "--resolve":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for --resolve")
			}
			options.resolve = argv[i]
		case "--info":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for --info")
			}
			options.info = argv[i]
		case "--ui-dir":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for --ui-dir")
			}
			options.uiDir = argv[i]
		case "--monaco-dir":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for --monaco-dir")
			}
			options.monacoDir = argv[i]
		case "--idle-timeout":
			i++
			if i >= len(argv) {
				return options, fmt.Errorf("missing value for --idle-timeout")
			}
			idleTimeout, err := time.ParseDuration(argv[i])
			if err != nil || idleTimeout < 0 {
				return options, fmt.Errorf("invalid idle timeout: %s", argv[i])
			}
			options.idleTimeout = idleTimeout
		case "--help", "-h":
			options.help = true
		default:
			if strings.HasPrefix(arg, "-") {
				return options, fmt.Errorf("Unknown argument: %s", arg)
			}
			positional = arg
		}
	}
	if options.repo == "" {
		options.repo = positional
	}
	return options, nil
}

func printUsage() {
	fmt.Print(`Usage: gitlane <repo-path> [--port 3840] [--host 127.0.0.1] [--no-open]
                      [--idle-timeout 30m]

Start a local web server that reads/writes the given git repository and
opens Gitlane in the browser (Monaco diffs). --idle-timeout exits after that
long without an HTTP request (0s disables it).
`)
}

func executableDir() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

func firstExisting(candidates []string) string {
	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func resolveUIDir(explicit string) (string, error) {
	candidates := []string{explicit, os.Getenv("GITLANE_UI_DIR")}
	exeDir := executableDir()
	if exeDir != "" {
		candidates = append(candidates,
			filepath.Join(exeDir, "..", "dist", "ui"),
			filepath.Join(exeDir, "dist", "ui"),
		)
	}
	cwd, _ := os.Getwd()
	candidates = append(candidates,
		filepath.Join(cwd, "dist", "ui"),
		filepath.Join(cwd, "packages", "gitlane", "dist", "ui"),
	)
	dir := firstExisting(candidates)
	if dir == "" {
		return "", fmt.Errorf("Gitlane UI not found. Run npm run build (or pass --ui-dir).")
	}
	if _, err := os.Stat(filepath.Join(dir, "index.html")); err != nil {
		return "", fmt.Errorf("Gitlane UI is incomplete (index.html missing). Run npm run build.")
	}
	return dir, nil
}

func resolveMonacoDir(explicit string) (string, error) {
	candidates := []string{explicit, os.Getenv("GITLANE_MONACO_DIR")}
	exeDir := executableDir()
	if exeDir != "" {
		candidates = append(candidates,
			filepath.Join(exeDir, "..", "node_modules", "monaco-editor", "min"),
			filepath.Join(exeDir, "..", "..", "node_modules", "monaco-editor", "min"),
			filepath.Join(exeDir, "..", "..", "..", "node_modules", "monaco-editor", "min"),
		)
	}
	cwd, _ := os.Getwd()
	candidates = append(candidates,
		filepath.Join(cwd, "node_modules", "monaco-editor", "min"),
		filepath.Join(cwd, "..", "node_modules", "monaco-editor", "min"),
	)
	dir := firstExisting(candidates)
	if dir == "" {
		return "", fmt.Errorf("monaco-editor is not installed. Reinstall Gitlane: npm install -g gitlane")
	}
	if _, err := os.Stat(filepath.Join(dir, "vs", "loader.js")); err != nil {
		return "", fmt.Errorf("monaco-editor is incomplete. Reinstall Gitlane: npm install -g gitlane")
	}
	return dir, nil
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", url)
	case "windows":
		cmd = exec.Command("cmd", "/c", "start", "", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil {
		fmt.Fprintf(os.Stderr, "Could not open a browser automatically: %v\n", err)
		fmt.Fprintf(os.Stderr, "Open %s manually.\n", url)
		return
	}
	_ = cmd.Process.Release()
}

type listenInfo struct {
	URL       string `json:"url"`
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Repo      string `json:"repo"`
	CSRFToken string `json:"csrfToken"`
}

func run() int {
	options, err := parseArgs(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if options.help {
		printUsage()
		return 0
	}
	if options.resolve != "" {
		repo, err := gitx.ResolveRepo(options.resolve)
		if err != nil {
			fmt.Fprintln(os.Stderr, gitx.MessageOf(err))
			return 1
		}
		fmt.Println(repo)
		return 0
	}
	if options.info != "" {
		repo, err := gitx.ResolveRepo(options.info)
		if err != nil {
			fmt.Fprintln(os.Stderr, gitx.MessageOf(err))
			return 1
		}
		info, err := gitx.GetRepoInfo(repo)
		if err != nil {
			fmt.Fprintln(os.Stderr, gitx.MessageOf(err))
			return 1
		}
		payload, _ := json.Marshal(info)
		fmt.Println(string(payload))
		return 0
	}

	repoInput := options.repo
	if repoInput == "" {
		repoInput, _ = os.Getwd()
	}
	repo, err := gitx.ResolveRepo(repoInput)
	if err != nil {
		fmt.Fprintln(os.Stderr, gitx.MessageOf(err))
		if strings.Contains(strings.ToLower(gitx.MessageOf(err)), "not a git") {
			printUsage()
		}
		return 1
	}
	uiDir, err := resolveUIDir(options.uiDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	monacoDir, err := resolveMonacoDir(options.monacoDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	listening, err := server.Listen(server.Options{
		Repo: repo, Host: options.host, Port: options.port, UIDir: uiDir, MonacoDir: monacoDir,
		IdleTimeout: options.idleTimeout,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if options.json {
		payload, _ := json.Marshal(listenInfo{
			URL: listening.URL, Host: listening.Host(), Port: listening.Port(),
			Repo: listening.Repo(), CSRFToken: listening.CSRF(),
		})
		fmt.Println(string(payload))
	} else {
		fmt.Println("Gitlane")
		fmt.Printf("  repo: %s\n", listening.Repo())
		fmt.Printf("  url:  %s\n", listening.URL)
	}
	if options.open {
		openBrowser(listening.URL)
	}

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	select {
	case <-signals:
	case <-listening.Done():
		fmt.Fprintln(os.Stderr, "Gitlane idle timeout reached; shutting down.")
	}
	_ = listening.Close()
	return 0
}

func main() {
	os.Exit(run())
}
