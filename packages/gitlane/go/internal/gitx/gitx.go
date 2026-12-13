package gitx

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"gitlane/internal/graph"
	"gitlane/internal/model"
)

const logSep = "XX7Nal-YARtTpjCikii9nJxER19D6diSyk-AWkPb"

var logFormat = strings.Join([]string{"%H", "%P", "%an", "%ae", "%at", "%s"}, logSep)
var detailsFormat = strings.Join([]string{"%H", "%P", "%an", "%ae", "%at", "%cn", "%ce", "%ct", "%B"}, logSep)

type Error struct {
	Message string
	Status  int
}

func (e *Error) Error() string { return e.Message }

func NewError(message string) *Error { return &Error{Message: message} }

func errorf(status int, format string, args ...any) *Error {
	return &Error{Message: fmt.Sprintf(format, args...), Status: status}
}

func StatusOf(err error) int {
	var e *Error
	if errors.As(err, &e) && e.Status != 0 {
		return e.Status
	}
	return 400
}

func MessageOf(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func mergeEnv(extra map[string]string) []string {
	base := map[string]string{}
	for _, entry := range os.Environ() {
		if i := strings.IndexByte(entry, '='); i >= 0 {
			base[entry[:i]] = entry[i+1:]
		}
	}
	base["GIT_TERMINAL_PROMPT"] = "0"
	base["GIT_OPTIONAL_LOCKS"] = "0"
	base["GCM_INTERACTIVE"] = "never"
	for k, v := range extra {
		base[k] = v
	}
	out := make([]string, 0, len(base))
	for k, v := range base {
		out = append(out, k+"="+v)
	}
	return out
}

// Run executes git in repo and returns stdout.
func Run(repo string, args []string, extraEnv map[string]string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = repo
	cmd.Env = mergeEnv(extraEnv)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err != nil {
		parts := []string{}
		if s := strings.TrimSpace(stderr.String()); s != "" {
			parts = append(parts, s)
		}
		if s := strings.TrimSpace(stdout.String()); s != "" {
			parts = append(parts, s)
		}
		if s := strings.TrimSpace(err.Error()); s != "" {
			parts = append(parts, s)
		}
		return "", NewError(strings.TrimSpace(strings.Join(parts, "\n")))
	}
	return stdout.String(), nil
}

func RunEdit(repo string, args []string) (string, error) {
	return Run(repo, args, map[string]string{
		"GIT_EDITOR":          "true",
		"GIT_SEQUENCE_EDITOR": "true",
	})
}

func ResolveRepo(inputPath string) (string, error) {
	abs, err := filepath.Abs(inputPath)
	if err != nil {
		return "", err
	}
	out, err := Run(abs, []string{"rev-parse", "--show-toplevel"}, nil)
	if err != nil {
		return "", err
	}
	toplevel := strings.TrimSpace(out)
	if toplevel == "" {
		return "", NewError("not a git repository")
	}
	return filepath.Abs(toplevel)
}

func IsGitRepo(inputPath string) bool {
	_, err := ResolveRepo(inputPath)
	return err == nil
}

func splitLines(text string) []string {
	if text == "" {
		return []string{}
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	return strings.Split(text, "\n")
}

func parseNameStatusZ(stdout string, dropFirst bool) []nameStatus {
	parts := strings.Split(stdout, "\x00")
	if dropFirst && len(parts) > 0 {
		parts = parts[1:]
	}
	records := []nameStatus{}
	for i := 0; i < len(parts); {
		spec := parts[i]
		if spec == "" {
			i++
			continue
		}
		kind := spec[0]
		if kind == 'R' || kind == 'C' {
			if i+2 >= len(parts) || parts[i+1] == "" || parts[i+2] == "" {
				break
			}
			records = append(records, nameStatus{Type: "R", OldFilePath: parts[i+1], NewFilePath: parts[i+2]})
			i += 3
		} else if kind == 'A' || kind == 'M' || kind == 'D' || kind == 'T' {
			if i+1 >= len(parts) || parts[i+1] == "" {
				break
			}
			t := string(kind)
			if kind == 'T' {
				t = "M"
			}
			records = append(records, nameStatus{Type: t, OldFilePath: parts[i+1], NewFilePath: parts[i+1]})
			i += 2
		} else {
			i++
		}
	}
	return records
}

type nameStatus struct {
	Type        string
	OldFilePath string
	NewFilePath string
}

type numStat struct {
	FilePath  string
	Additions *int
	Deletions *int
}

func parseNumStatZ(stdout string, dropFirst bool) []numStat {
	parts := strings.Split(stdout, "\x00")
	if dropFirst && len(parts) > 0 {
		parts = parts[1:]
	}
	records := []numStat{}
	for i := 0; i < len(parts) && parts[i] != ""; {
		fields := strings.Split(parts[i], "\t")
		if len(fields) != 3 {
			break
		}
		rec := numStat{}
		if fields[0] == "-" {
			rec.Additions = nil
		} else if n, err := strconv.Atoi(fields[0]); err == nil {
			rec.Additions = &n
		}
		if fields[1] == "-" {
			rec.Deletions = nil
		} else if n, err := strconv.Atoi(fields[1]); err == nil {
			rec.Deletions = &n
		}
		if fields[2] != "" {
			rec.FilePath = fields[2]
			records = append(records, rec)
			i++
		} else {
			if i+2 >= len(parts) {
				break
			}
			rec.FilePath = parts[i+2]
			records = append(records, rec)
			i += 3
		}
	}
	return records
}

func execDiff(repo, fromHash, toHash, flag string) (string, bool, error) {
	filter := "AMDR"
	same := fromHash != "" && toHash != "" && fromHash == toHash
	var args []string
	dropFirst := false
	if same || fromHash == "" {
		args = []string{"diff-tree", flag, "-r", "--root", "--find-renames", "--diff-filter=" + filter, "-z", toHash}
		dropFirst = true
	} else {
		args = []string{"diff", flag, "--find-renames", "--diff-filter=" + filter, "-z", fromHash}
		if toHash != "" && toHash != model.Uncommitted {
			args = append(args, toHash)
		}
	}
	stdout, err := Run(repo, args, nil)
	if err != nil {
		return "", dropFirst, err
	}
	return stdout, dropFirst, nil
}

func getDiffNameStatus(repo, fromHash, toHash string) ([]nameStatus, error) {
	stdout, dropFirst, err := execDiff(repo, fromHash, toHash, "--name-status")
	if err != nil {
		return nil, err
	}
	return parseNameStatusZ(stdout, dropFirst), nil
}

func getDiffNumStat(repo, fromHash, toHash string) ([]numStat, error) {
	stdout, dropFirst, err := execDiff(repo, fromHash, toHash, "--numstat")
	if err != nil {
		return nil, err
	}
	return parseNumStatZ(stdout, dropFirst), nil
}

type porcelainEntry struct {
	FilePath string
	C1       string
	C2       string
}

func parsePorcelainZ(stdout string) []porcelainEntry {
	output := strings.Split(stdout, "\x00")
	entries := []porcelainEntry{}
	for i := 0; i < len(output) && output[i] != ""; {
		if len(output[i]) < 4 {
			break
		}
		entry := porcelainEntry{
			C1:       output[i][0:1],
			C2:       output[i][1:2],
			FilePath: output[i][3:],
		}
		entries = append(entries, entry)
		if entry.C1 == "R" || entry.C2 == "R" || entry.C1 == "C" || entry.C2 == "C" {
			i += 2
		} else {
			i++
		}
	}
	return entries
}

func readPorcelainStatus(repo string) ([]porcelainEntry, error) {
	stdout, err := Run(repo, []string{"status", "-s", "--untracked-files=all", "--porcelain", "-z"}, nil)
	if err != nil {
		return nil, err
	}
	return parsePorcelainZ(stdout), nil
}

type statusFiles struct {
	Deleted   []string
	Untracked []string
}

func getStatusFiles(repo string) (statusFiles, error) {
	status := statusFiles{Deleted: []string{}, Untracked: []string{}}
	entries, err := readPorcelainStatus(repo)
	if err != nil {
		return status, err
	}
	for _, entry := range entries {
		if entry.C1 == "D" || entry.C2 == "D" {
			status.Deleted = append(status.Deleted, entry.FilePath)
		} else if entry.C1 == "?" || entry.C2 == "?" {
			status.Untracked = append(status.Untracked, entry.FilePath)
		}
	}
	return status, nil
}

func mergeFileChanges(nameStatuses []nameStatus, numStats []numStat, status *statusFiles) []model.FileChange {
	fileChanges := make([]model.FileChange, 0, len(nameStatuses))
	lookup := make(map[string]int, len(nameStatuses))
	for _, rec := range nameStatuses {
		lookup[rec.NewFilePath] = len(fileChanges)
		fileChanges = append(fileChanges, model.FileChange{
			OldFilePath: rec.OldFilePath,
			NewFilePath: rec.NewFilePath,
			Type:        rec.Type,
		})
	}
	if status != nil {
		for _, filePath := range status.Deleted {
			if idx, ok := lookup[filePath]; ok {
				fileChanges[idx].Type = "D"
			} else {
				fileChanges = append(fileChanges, model.FileChange{
					OldFilePath: filePath,
					NewFilePath: filePath,
					Type:        "D",
				})
			}
		}
		for _, filePath := range status.Untracked {
			if idx, ok := lookup[filePath]; ok {
				if fileChanges[idx].Type == "D" {
					fileChanges[idx].Type = "M"
				}
				continue
			}
			lookup[filePath] = len(fileChanges)
			fileChanges = append(fileChanges, model.FileChange{
				OldFilePath: filePath,
				NewFilePath: filePath,
				Type:        "U",
			})
		}
	}
	for _, rec := range numStats {
		if idx, ok := lookup[rec.FilePath]; ok {
			fileChanges[idx].Additions = rec.Additions
			fileChanges[idx].Deletions = rec.Deletions
		}
	}
	return fileChanges
}

func getRefs(repo string) (graph.RepoRefs, error) {
	refs := graph.RepoRefs{}
	stdout, err := Run(repo, []string{"show-ref", "-d", "--head"}, nil)
	if err != nil {
		return refs, nil
	}
	tagIndex := map[string]int{}
	type tagEntry struct {
		hash      string
		name      string
		annotated bool
	}
	tags := []tagEntry{}
	for _, line := range splitLines(stdout) {
		if line == "" {
			continue
		}
		sp := strings.IndexByte(line, ' ')
		if sp < 0 {
			continue
		}
		hash := line[:sp]
		ref := line[sp+1:]
		switch {
		case strings.HasPrefix(ref, "refs/heads/"):
			refs.Heads = append(refs.Heads, graph.NamedHash{Hash: hash, Name: ref[len("refs/heads/"):]})
		case strings.HasPrefix(ref, "refs/tags/"):
			annotated := strings.HasSuffix(ref, "^{}")
			name := ref[len("refs/tags/"):]
			if annotated {
				name = name[:len(name)-3]
			}
			if idx, ok := tagIndex[name]; ok {
				if annotated {
					tags[idx] = tagEntry{hash: hash, name: name, annotated: true}
				}
			} else {
				tagIndex[name] = len(tags)
				tags = append(tags, tagEntry{hash: hash, name: name, annotated: annotated})
			}
		case strings.HasPrefix(ref, "refs/remotes/"):
			if !strings.HasSuffix(ref, "/HEAD") {
				refs.Remotes = append(refs.Remotes, graph.NamedHash{Hash: hash, Name: ref[len("refs/remotes/"):]})
			}
		case ref == "HEAD":
			h := hash
			refs.Head = &h
		}
	}
	for _, t := range tags {
		refs.Tags = append(refs.Tags, graph.TagHash{Hash: t.hash, Name: t.name, Annotated: t.annotated})
	}
	return refs, nil
}

func countUncommitted(repo string) (int, error) {
	stdout, err := Run(repo, []string{"status", "--untracked-files=all", "--porcelain"}, nil)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, line := range splitLines(stdout) {
		if line != "" {
			count++
		}
	}
	return count, nil
}

func branchFromSymbolicRef(repo string) *string {
	stdout, err := Run(repo, []string{"symbolic-ref", "--quiet", "HEAD"}, nil)
	if err != nil {
		return nil
	}
	ref := strings.TrimSpace(stdout)
	if strings.HasPrefix(ref, "refs/heads/") {
		name := ref[len("refs/heads/"):]
		return &name
	}
	if ref == "" {
		return nil
	}
	return &ref
}

func getHeadBranch(repo string) *string {
	stdout, err := Run(repo, []string{"rev-parse", "--abbrev-ref", "HEAD"}, nil)
	if err != nil {
		return branchFromSymbolicRef(repo)
	}
	name := strings.TrimSpace(stdout)
	if name == "" || name == "HEAD" {
		return branchFromSymbolicRef(repo)
	}
	return &name
}

func ListRemotes(repo string) []string {
	stdout, err := Run(repo, []string{"remote"}, nil)
	if err != nil {
		return []string{}
	}
	remotes := []string{}
	for _, line := range splitLines(stdout) {
		line = strings.TrimSpace(line)
		if line != "" {
			remotes = append(remotes, line)
		}
	}
	return remotes
}

func ListStashes(repo string) []model.StashRecord {
	stdout, err := Run(repo, []string{"stash", "list", "--format=%H%x1f%gd%x1f%P%x1f%at%x1f%an%x1f%ae%x1f%s"}, nil)
	if err != nil {
		return []model.StashRecord{}
	}
	stashes := []model.StashRecord{}
	for _, line := range splitLines(stdout) {
		if line == "" {
			continue
		}
		fields := strings.Split(line, "\x1f")
		for len(fields) < 7 {
			fields = append(fields, "")
		}
		hash, selector, parents := fields[0], fields[1], fields[2]
		if hash == "" || selector == "" {
			continue
		}
		parentHashes := []string{}
		if parents != "" {
			parentHashes = strings.Fields(parents)
		}
		var baseHash *string
		if len(parentHashes) > 0 {
			baseHash = &parentHashes[0]
		}
		date, _ := strconv.ParseInt(fields[3], 10, 64)
		message := fields[6]
		if message == "" {
			message = selector
		}
		stashes = append(stashes, model.StashRecord{
			Hash: hash, Selector: selector, BaseHash: baseHash, Date: date,
			Author: fields[4], Email: fields[5], Message: message,
		})
	}
	return stashes
}

var taggerRe = regexp.MustCompile(`^tagger (.+) <([^>]+)> (\d+)`)

func GetTagDetails(repo, name string) (model.TagDetails, error) {
	if name == "" || strings.HasPrefix(name, "-") || strings.ContainsAny(name, "\x00\n\r") {
		return model.TagDetails{}, NewError("invalid tag name")
	}
	objectType, err := Run(repo, []string{"cat-file", "-t", "refs/tags/" + name}, nil)
	if err != nil {
		return model.TagDetails{}, errorf(400, "tag not found: %s", name)
	}
	commitHash, err := Run(repo, []string{"rev-parse", "refs/tags/" + name + "^{}"}, nil)
	if err != nil {
		return model.TagDetails{}, err
	}
	commitHash = strings.TrimSpace(commitHash)
	if strings.TrimSpace(objectType) != "tag" {
		return model.TagDetails{
			Name: name, Annotated: false, TagHash: commitHash, CommitHash: commitHash,
		}, nil
	}
	tagHash, err := Run(repo, []string{"rev-parse", "refs/tags/" + name}, nil)
	if err != nil {
		return model.TagDetails{}, err
	}
	tagHash = strings.TrimSpace(tagHash)
	payload, err := Run(repo, []string{"cat-file", "-p", "refs/tags/" + name}, nil)
	if err != nil {
		return model.TagDetails{}, err
	}
	taggerLine := ""
	for _, line := range splitLines(payload) {
		if strings.HasPrefix(line, "tagger ") {
			taggerLine = line
			break
		}
	}
	message := ""
	if blank := strings.Index(payload, "\n\n"); blank >= 0 {
		message = strings.TrimRight(payload[blank+2:], "\n")
	}
	details := model.TagDetails{
		Name: name, Annotated: true, TagHash: tagHash, CommitHash: commitHash, Message: message,
	}
	if m := taggerRe.FindStringSubmatch(taggerLine); m != nil {
		details.Tagger = m[1]
		details.Email = m[2]
		details.Date, _ = strconv.ParseInt(m[3], 10, 64)
	}
	return details, nil
}

func GetRepoInfo(repo string) (model.RepoInfo, error) {
	var refs graph.RepoRefs
	var branch *string
	var uncommitted int
	if err := runParallel(
		func() error {
			var err error
			refs, err = getRefs(repo)
			return err
		},
		func() error {
			branch = getHeadBranch(repo)
			return nil
		},
		func() error {
			var err error
			uncommitted, err = countUncommitted(repo)
			return err
		},
	); err != nil {
		return model.RepoInfo{}, err
	}
	return model.RepoInfo{
		Repo:        repo,
		Head:        refs.Head,
		Branch:      branch,
		Detached:    branch == nil && refs.Head != nil,
		Uncommitted: uncommitted,
	}, nil
}

func headExists(repo string) bool {
	_, err := Run(repo, []string{"rev-parse", "--verify", "HEAD"}, nil)
	return err == nil
}

func repoHasCommits(repo string) bool {
	stdout, err := Run(repo, []string{"rev-list", "-n", "1", "--all"}, nil)
	return err == nil && strings.TrimSpace(stdout) != ""
}

func isSafeRev(value string) bool {
	return value != "" && !strings.HasPrefix(value, "-") && !strings.ContainsAny(value, "\x00\n\r")
}

type LogOptions struct {
	MaxCommits         int
	BranchFilter       []string
	ShowRemoteBranches bool
	ShowTags           bool
	HasHead            bool
	ExtraTips          []string
}

func readCommitLog(repo string, options LogOptions) ([]model.Commit, error) {
	args := []string{
		"-c", "log.showSignature=false",
		"log",
		"--max-count=" + strconv.Itoa(options.MaxCommits),
		"--format=" + logFormat,
		"--date-order",
	}
	if options.BranchFilter != nil {
		for _, b := range options.BranchFilter {
			if isSafeRev(b) {
				args = append(args, b)
			}
		}
	} else {
		args = append(args, "--branches")
		if options.ShowTags {
			args = append(args, "--tags")
		}
		if options.ShowRemoteBranches {
			args = append(args, "--remotes")
		}
		if options.HasHead {
			args = append(args, "HEAD")
		}
		for _, tip := range options.ExtraTips {
			if isSafeRev(tip) {
				args = append(args, tip)
			}
		}
	}
	args = append(args, "--")
	stdout, err := Run(repo, args, nil)
	if err != nil {
		return nil, err
	}
	commits := []model.Commit{}
	for _, line := range splitLines(stdout) {
		if line == "" {
			continue
		}
		parts := strings.Split(line, logSep)
		if len(parts) < 6 {
			continue
		}
		parents := []string{}
		if parts[1] != "" {
			parents = strings.Split(parts[1], " ")
		}
		date, _ := strconv.ParseInt(parts[4], 10, 64)
		commits = append(commits, model.Commit{
			Hash: parts[0], Parents: parents, Author: parts[2], Email: parts[3],
			Date: date, Message: parts[5],
		})
	}
	return commits, nil
}

type CommitsOptions struct {
	MaxCommits         int
	ShowRemoteBranches bool
	ShowStashes        bool
	ShowTags           bool
	Branches           []string
}

type CommitsResult struct {
	Repo                 string            `json:"repo"`
	Head                 *string           `json:"head"`
	MoreCommitsAvailable bool              `json:"moreCommitsAvailable"`
	MaxCommits           int               `json:"maxCommits"`
	Branches             []string          `json:"branches"`
	Remotes              []string          `json:"remotes"`
	Branch               *string           `json:"branch"`
	Detached             bool              `json:"detached"`
	Commits              []model.Commit    `json:"commits"`
	Layout               model.GraphLayout `json:"layout"`
}

func GetCommits(repo string, options CommitsOptions) (CommitsResult, error) {
	maxCommits := options.MaxCommits
	if maxCommits <= 0 {
		maxCommits = model.DefaultMaxCommits
	}
	var branchFilter []string
	if len(options.Branches) > 0 {
		branchFilter = options.Branches
	}

	var hasHead bool
	var hasCommits bool
	var refs graph.RepoRefs
	var stashList []model.StashRecord
	var uncommittedCount int
	var branch *string
	var remotes []string
	if err := runParallel(
		func() error { hasHead = headExists(repo); return nil },
		func() error { hasCommits = repoHasCommits(repo); return nil },
		func() error {
			var err error
			refs, err = getRefs(repo)
			return err
		},
		func() error {
			if options.ShowStashes {
				stashList = ListStashes(repo)
			} else {
				stashList = []model.StashRecord{}
			}
			return nil
		},
		func() error {
			var err error
			uncommittedCount, err = countUncommitted(repo)
			return err
		},
		func() error { branch = getHeadBranch(repo); return nil },
		func() error { remotes = ListRemotes(repo); return nil },
	); err != nil {
		return CommitsResult{}, err
	}

	stashBaseHashes := []string{}
	seen := map[string]bool{}
	for _, stash := range stashList {
		if stash.BaseHash != nil && *stash.BaseHash != "" && !seen[*stash.BaseHash] {
			seen[*stash.BaseHash] = true
			stashBaseHashes = append(stashBaseHashes, *stash.BaseHash)
		}
	}
	logCommits := []model.Commit{}
	if hasCommits {
		var err error
		logCommits, err = readCommitLog(repo, LogOptions{
			MaxCommits:         maxCommits,
			BranchFilter:       branchFilter,
			ShowRemoteBranches: options.ShowRemoteBranches,
			ShowTags:           options.ShowTags,
			HasHead:            hasHead,
			ExtraTips:          stashBaseHashes,
		})
		if err != nil {
			return CommitsResult{}, err
		}
	}
	more := len(logCommits) >= maxCommits

	var uncommittedRow *model.Commit
	if uncommittedCount > 0 {
		row := graph.UncommittedCommit(refs.Head, uncommittedCount, time.Now().Unix())
		uncommittedRow = &row
	}
	commits, layout := graph.AssembleCommitGraph(
		logCommits, stashList, uncommittedRow, refs, options.ShowTags, options.ShowRemoteBranches,
	)
	headNames := make([]string, 0, len(refs.Heads))
	for _, h := range refs.Heads {
		headNames = append(headNames, h.Name)
	}
	return CommitsResult{
		Repo:                 repo,
		Head:                 refs.Head,
		MoreCommitsAvailable: more,
		MaxCommits:           maxCommits,
		Branches:             headNames,
		Remotes:              remotes,
		Branch:               branch,
		Detached:             branch == nil && refs.Head != nil,
		Commits:              commits,
		Layout:               layout,
	}, nil
}

func getUnbornFileChanges(repo string) ([]model.FileChange, error) {
	entries, err := readPorcelainStatus(repo)
	if err != nil {
		return nil, err
	}
	changes := make([]model.FileChange, 0, len(entries))
	for _, entry := range entries {
		kind := "M"
		if entry.C1 == "?" || entry.C2 == "?" {
			kind = "U"
		} else if entry.C1 == "A" || entry.C2 == "A" {
			kind = "A"
		} else if entry.C1 == "D" || entry.C2 == "D" {
			kind = "D"
		}
		changes = append(changes, model.FileChange{
			OldFilePath: entry.FilePath,
			NewFilePath: entry.FilePath,
			Type:        kind,
		})
	}
	return changes, nil
}

func GetCommitDetails(repo, hash string) (model.CommitDetails, error) {
	if !isSafeRev(hash) && hash != model.Uncommitted {
		return model.CommitDetails{}, NewError("invalid commit hash")
	}
	if hash == model.Uncommitted {
		info, err := GetRepoInfo(repo)
		if err != nil {
			return model.CommitDetails{}, err
		}
		if info.Head == nil {
			changes, err := getUnbornFileChanges(repo)
			if err != nil {
				return model.CommitDetails{}, err
			}
			return model.CommitDetails{
				Hash: model.Uncommitted, Parents: []string{}, Date: time.Now().Unix(),
				Body: "Working tree (no commits yet)", FileChanges: changes,
				FromHash: nil, ToHash: model.Uncommitted,
			}, nil
		}
		var nameStatuses []nameStatus
		var numStats []numStat
		var status statusFiles
		if err := runParallel(
			func() error {
				var err error
				nameStatuses, err = getDiffNameStatus(repo, "HEAD", model.Uncommitted)
				return err
			},
			func() error {
				var err error
				numStats, err = getDiffNumStat(repo, "HEAD", model.Uncommitted)
				return err
			},
			func() error {
				var err error
				status, err = getStatusFiles(repo)
				return err
			},
		); err != nil {
			return model.CommitDetails{}, err
		}
		parents := []string{*info.Head}
		return model.CommitDetails{
			Hash: model.Uncommitted, Parents: parents, Date: time.Now().Unix(),
			FileChanges: mergeFileChanges(nameStatuses, numStats, &status),
			FromHash:    info.Head, ToHash: model.Uncommitted,
		}, nil
	}

	stdout, err := Run(repo, []string{
		"-c", "log.showSignature=false",
		"show", "--quiet", hash, "--format=" + detailsFormat,
	}, nil)
	if err != nil {
		return model.CommitDetails{}, err
	}
	parts := strings.Split(stdout, logSep)
	if len(parts) < 9 {
		return model.CommitDetails{}, NewError("could not parse commit details")
	}
	parents := []string{}
	if parts[1] != "" {
		parents = strings.Fields(parts[1])
	}
	fromHash := hash
	if len(parents) > 0 {
		fromHash = hash + "^"
	}
	var nameStatuses []nameStatus
	var numStats []numStat
	if err := runParallel(
		func() error {
			var err error
			nameStatuses, err = getDiffNameStatus(repo, fromHash, hash)
			return err
		},
		func() error {
			var err error
			numStats, err = getDiffNumStat(repo, fromHash, hash)
			return err
		},
	); err != nil {
		return model.CommitDetails{}, err
	}
	date, _ := strconv.ParseInt(parts[4], 10, 64)
	committerDate, _ := strconv.ParseInt(parts[7], 10, 64)
	body := strings.TrimRight(strings.Join(parts[8:], logSep), "\n")
	var fromPtr *string
	if len(parents) > 0 {
		fromPtr = &parents[0]
	} else {
		fromPtr = &hash
	}
	return model.CommitDetails{
		Hash: parts[0], Parents: parents, Author: parts[2], Email: parts[3], Date: date,
		Committer: parts[5], CommitterEmail: parts[6], CommitterDate: committerDate,
		Body: body, FileChanges: mergeFileChanges(nameStatuses, numStats, nil),
		FromHash: fromPtr, ToHash: hash,
	}, nil
}

type Comparison struct {
	FromHash    string             `json:"fromHash"`
	ToHash      string             `json:"toHash"`
	FileChanges []model.FileChange `json:"fileChanges"`
}

func GetCommitComparison(repo, fromHash, toHash string) (Comparison, error) {
	if (fromHash != "" && !isSafeRev(fromHash)) || (toHash != "" && !isSafeRev(toHash)) {
		return Comparison{}, NewError("invalid revision")
	}
	toUncommitted := toHash == model.Uncommitted
	target := toHash
	if toUncommitted {
		target = model.Uncommitted
	}
	var nameStatuses []nameStatus
	var numStats []numStat
	var status *statusFiles
	if err := runParallel(
		func() error {
			var err error
			nameStatuses, err = getDiffNameStatus(repo, fromHash, target)
			return err
		},
		func() error {
			var err error
			numStats, err = getDiffNumStat(repo, fromHash, target)
			return err
		},
		func() error {
			if !toUncommitted {
				return nil
			}
			files, err := getStatusFiles(repo)
			if err != nil {
				return err
			}
			status = &files
			return nil
		},
	); err != nil {
		return Comparison{}, err
	}
	return Comparison{
		FromHash: fromHash, ToHash: toHash,
		FileChanges: mergeFileChanges(nameStatuses, numStats, status),
	}, nil
}

func assertInsideRepo(repo, filePath string) (string, error) {
	root, err := filepath.Abs(repo)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.Abs(filepath.Join(repo, filePath))
	if err != nil {
		return "", err
	}
	if resolved != root && !strings.HasPrefix(resolved, root+string(filepath.Separator)) {
		return "", NewError("Path is outside the repository")
	}
	return resolved, nil
}

func assertRealPathInsideRepo(repo, realFile string) error {
	root, err := filepath.Abs(repo)
	if err != nil {
		return err
	}
	if realFile != root && !strings.HasPrefix(realFile, root+string(filepath.Separator)) {
		return NewError("Path is outside the repository")
	}
	return nil
}

func readWorkingTreeFile(repo, filePath string) (string, error) {
	abs, err := assertInsideRepo(repo, filePath)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(abs)
		if err != nil {
			return "", err
		}
		return target, nil
	}
	if !info.Mode().IsRegular() {
		return "", nil
	}
	realFile, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	realRoot, err := filepath.EvalSymlinks(repo)
	if err != nil {
		return "", err
	}
	if err := assertRealPathInsideRepo(realRoot, realFile); err != nil {
		return "", err
	}
	content, err := os.ReadFile(realFile)
	if err != nil {
		return "", err
	}
	return string(content), nil
}

var missingFileRe = regexp.MustCompile(`(?i)does not exist in|exists on disk, but not in|is in the index, but not at|did not match any files|exists on disk, but not in '`)

func isMissingFileAtRevision(message string) bool {
	return missingFileRe.MatchString(message)
}

// GetFileAtRevision reads a file at a revision; empty string when that side does not exist.
func GetFileAtRevision(repo, rev, filePath string) (string, error) {
	if filePath == "" {
		return "", NewError("file path is required")
	}
	if _, err := assertInsideRepo(repo, filePath); err != nil {
		return "", err
	}
	if rev == "" || rev == model.Uncommitted {
		return readWorkingTreeFile(repo, filePath)
	}
	if !isSafeRev(rev) {
		return "", NewError("invalid revision")
	}
	stdout, err := Run(repo, []string{"show", rev + ":" + filePath}, nil)
	if err != nil {
		if isMissingFileAtRevision(err.Error()) {
			return "", nil
		}
		return "", err
	}
	return stdout, nil
}

type DiffSides struct {
	Left   DiffSide `json:"left"`
	Right  DiffSide `json:"right"`
	Status string   `json:"status"`
}

type DiffSide struct {
	Rev     string `json:"rev"`
	Path    string `json:"path"`
	Content string `json:"content"`
}

func GetFileDiffSides(repo string, status, fromHash, toHash, oldFilePath, newFilePath, filePath string) (DiffSides, error) {
	if status == "" {
		status = "M"
	}
	leftPath := oldFilePath
	if leftPath == "" {
		leftPath = filePath
	}
	rightPath := newFilePath
	if rightPath == "" {
		rightPath = filePath
	}
	left := ""
	right := ""
	var err error
	if status != "A" && status != "U" {
		left, err = GetFileAtRevision(repo, fromHash, leftPath)
		if err != nil {
			return DiffSides{}, err
		}
	}
	if status != "D" {
		right, err = GetFileAtRevision(repo, toHash, rightPath)
		if err != nil {
			return DiffSides{}, err
		}
	}
	rightRev := toHash
	if toHash == model.Uncommitted {
		rightRev = "Working Tree"
	}
	return DiffSides{
		Left:   DiffSide{Rev: fromHash, Path: leftPath, Content: left},
		Right:  DiffSide{Rev: rightRev, Path: rightPath, Content: right},
		Status: status,
	}, nil
}

func AssertSafeText(value, label string) error {
	if value == "" {
		return NewError(label + " is required")
	}
	if strings.ContainsAny(value, "\x00\n\r") {
		return NewError("invalid " + label)
	}
	return nil
}

func AssertSafeRef(value, label string) error {
	if err := AssertSafeText(value, label); err != nil {
		return err
	}
	if strings.HasPrefix(value, "-") {
		return NewError("invalid " + label)
	}
	return nil
}

func runParallel(fns ...func() error) error {
	var wg sync.WaitGroup
	var mu sync.Mutex
	var firstErr error
	for _, fn := range fns {
		wg.Add(1)
		go func(f func() error) {
			defer wg.Done()
			if err := f(); err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				mu.Unlock()
			}
		}(fn)
	}
	wg.Wait()
	return firstErr
}
