package actions

import (
	"fmt"
	"strconv"
	"strings"

	"gitlane/internal/gitx"
	"gitlane/internal/model"
)

type Params map[string]any

func strParam(params Params, keys ...string) string {
	for _, key := range keys {
		if v, ok := params[key]; ok {
			if s, ok := v.(string); ok {
				return s
			}
		}
	}
	return ""
}

func boolParam(params Params, key string) bool {
	v, ok := params[key]
	if !ok {
		return false
	}
	b, ok := v.(bool)
	return ok && b
}

func truthy(values ...any) bool {
	for _, v := range values {
		switch value := v.(type) {
		case bool:
			if value {
				return true
			}
		case string:
			if value != "" {
				return true
			}
		case float64:
			if value != 0 {
				return true
			}
		case int:
			if value != 0 {
				return true
			}
		case nil:
		default:
			return true
		}
	}
	return false
}

func Checkout(repo string, params Params) (model.RepoInfo, error) {
	target := strParam(params, "target", "hash", "branch")
	if err := gitx.AssertSafeRef(target, "checkout target"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"checkout", target}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func CreateBranch(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	commitHash := strParam(params, "commitHash", "hash")
	if err := gitx.AssertSafeRef(name, "branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(commitHash, "commit hash"); err != nil {
		return model.RepoInfo{}, err
	}
	if commitHash == model.Uncommitted {
		return model.RepoInfo{}, gitx.NewError("commit hash is required")
	}
	checkoutAfter := boolParam(params, "checkout")
	force := boolParam(params, "force")
	if checkoutAfter && !force {
		if _, err := gitx.Run(repo, []string{"checkout", "-b", name, commitHash}, nil); err != nil {
			return model.RepoInfo{}, err
		}
	} else {
		args := []string{"branch"}
		if force {
			args = append(args, "-f")
		}
		args = append(args, name, commitHash)
		if _, err := gitx.Run(repo, args, nil); err != nil {
			return model.RepoInfo{}, err
		}
		if checkoutAfter {
			if _, err := gitx.Run(repo, []string{"checkout", name}, nil); err != nil {
				return model.RepoInfo{}, err
			}
		}
	}
	return gitx.GetRepoInfo(repo)
}

func DeleteBranch(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	if err := gitx.AssertSafeRef(name, "branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	flag := "-d"
	if boolParam(params, "force") {
		flag = "-D"
	}
	if _, err := gitx.Run(repo, []string{"branch", flag, name}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func RenameBranch(repo string, params Params) (model.RepoInfo, error) {
	oldName := strParam(params, "oldName")
	newName := strParam(params, "newName")
	if err := gitx.AssertSafeRef(oldName, "old branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(newName, "new branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"branch", "-m", oldName, newName}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func MergeRef(repo string, params Params) (model.RepoInfo, error) {
	ref := strParam(params, "ref", "hash")
	if err := gitx.AssertSafeRef(ref, "merge ref"); err != nil {
		return model.RepoInfo{}, err
	}
	status, err := gitx.Run(repo, []string{"status", "--untracked-files=all", "--porcelain"}, nil)
	if err != nil {
		return model.RepoInfo{}, err
	}
	dirtyBefore := strings.TrimSpace(status) != ""
	args := []string{"merge", "--no-edit"}
	if boolParam(params, "noFastForward") {
		args = append(args, "--no-ff")
	}
	if boolParam(params, "squash") {
		args = append(args, "--squash")
	}
	args = append(args, ref)
	if _, err := gitx.RunEdit(repo, args); err != nil {
		return model.RepoInfo{}, err
	}
	if !boolParam(params, "squash") {
		return gitx.GetRepoInfo(repo)
	}
	if _, err := gitx.RunEdit(repo, []string{"commit", "--no-edit", "-m", "Squash merge " + ref}); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "nothing to commit") {
			return gitx.GetRepoInfo(repo)
		}
		mode := "--hard"
		if dirtyBefore {
			mode = "--mixed"
		}
		_, _ = gitx.Run(repo, []string{"reset", mode, "HEAD"}, nil)
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func RebaseOnto(repo string, params Params) (model.RepoInfo, error) {
	ref := strParam(params, "ref", "hash")
	if err := gitx.AssertSafeRef(ref, "rebase ref"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.RunEdit(repo, []string{"rebase", ref}); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func ResetTo(repo string, params Params) (model.RepoInfo, error) {
	target := strParam(params, "hash", "commit")
	if target == "" {
		target = "HEAD"
	}
	if err := gitx.AssertSafeRef(target, "reset target"); err != nil {
		return model.RepoInfo{}, err
	}
	mode := strParam(params, "mode")
	flag := "--mixed"
	if mode == "soft" {
		flag = "--soft"
	} else if mode == "hard" {
		flag = "--hard"
	}
	if _, err := gitx.Run(repo, []string{"reset", flag, target}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func CherryPick(repo string, params Params) (model.RepoInfo, error) {
	hash := strParam(params, "hash")
	if err := gitx.AssertSafeRef(hash, "commit hash"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"cherry-pick"}
	if boolParam(params, "recordOrigin") {
		args = append(args, "-x")
	}
	if boolParam(params, "noCommit") {
		args = append(args, "-n")
	}
	if parent := parentIndex(params); parent != "" {
		args = append(args, "-m", parent)
	}
	args = append(args, hash)
	if _, err := gitx.RunEdit(repo, args); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func parentIndex(params Params) string {
	v, ok := params["parentIndex"]
	if !ok || !truthy(v) {
		return ""
	}
	switch value := v.(type) {
	case float64:
		return strconv.FormatInt(int64(value), 10)
	case int:
		return strconv.Itoa(value)
	case string:
		return value
	default:
		return fmt.Sprint(value)
	}
}

func RevertCommit(repo string, params Params) (model.RepoInfo, error) {
	hash := strParam(params, "hash")
	if err := gitx.AssertSafeRef(hash, "commit hash"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"revert", "--no-edit"}
	if parent := parentIndex(params); parent != "" {
		args = append(args, "-m", parent)
	}
	args = append(args, hash)
	if _, err := gitx.RunEdit(repo, args); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func DropCommit(repo string, params Params) (model.RepoInfo, error) {
	hash := strParam(params, "hash")
	if err := gitx.AssertSafeRef(hash, "commit hash"); err != nil {
		return model.RepoInfo{}, err
	}
	line, err := gitx.Run(repo, []string{"rev-list", "--parents", "-n", "1", hash}, nil)
	if err != nil {
		return model.RepoInfo{}, err
	}
	parts := strings.Fields(line)
	if len(parts) > 2 {
		return model.RepoInfo{}, gitx.NewError("cannot drop a merge commit")
	}
	if len(parts) < 2 {
		return model.RepoInfo{}, gitx.NewError("cannot drop a root commit")
	}
	if _, err := gitx.RunEdit(repo, []string{"rebase", "--onto", hash + "^", hash}); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func AddTag(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	hash := strParam(params, "hash")
	if err := gitx.AssertSafeRef(name, "tag name"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(hash, "commit hash"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"tag"}
	annotated := true
	if v, ok := params["annotated"]; ok {
		if b, ok := v.(bool); ok && !b {
			annotated = false
		}
	}
	if annotated {
		message := strParam(params, "message")
		if message == "" {
			message = name
		}
		args = append(args, "-a", "-m", message)
	}
	args = append(args, name, hash)
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func DeleteTag(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	if err := gitx.AssertSafeRef(name, "tag name"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"tag", "-d", name}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	if remote := strParam(params, "remote"); remote != "" {
		if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
			return model.RepoInfo{}, err
		}
		if _, err := gitx.Run(repo, []string{"push", remote, ":refs/tags/" + name}, nil); err != nil {
			return model.RepoInfo{}, err
		}
	}
	return gitx.GetRepoInfo(repo)
}

func PushTag(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	remote := strParam(params, "remote")
	if err := gitx.AssertSafeRef(name, "tag name"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"push", remote, "refs/tags/" + name}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func PushBranch(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	remote := strParam(params, "remote")
	if err := gitx.AssertSafeRef(name, "branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"push"}
	if boolParam(params, "setUpstream") {
		args = append(args, "-u")
	}
	if boolParam(params, "forceWithLease") {
		args = append(args, "--force-with-lease")
	} else if boolParam(params, "force") {
		args = append(args, "--force")
	}
	args = append(args, remote, name)
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func FetchRemotes(repo string, params Params) (model.RepoInfo, error) {
	args := []string{"fetch"}
	if boolParam(params, "prune") {
		args = append(args, "--prune")
	}
	if remote := strParam(params, "remote"); remote != "" {
		if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
			return model.RepoInfo{}, err
		}
		args = append(args, remote)
	} else {
		args = append(args, "--all")
	}
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func PullBranch(repo string, params Params) (model.RepoInfo, error) {
	remote := strParam(params, "remote")
	branch := strParam(params, "branch")
	if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(branch, "branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"pull", "--no-edit"}
	if boolParam(params, "noFastForward") {
		args = append(args, "--no-ff")
	}
	if boolParam(params, "squash") {
		args = append(args, "--squash")
	}
	args = append(args, remote, branch)
	if _, err := gitx.RunEdit(repo, args); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func DeleteRemoteBranch(repo string, params Params) (model.RepoInfo, error) {
	remote := strParam(params, "remote")
	name := strParam(params, "name")
	if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(name, "branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"push", remote, "--delete", name}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func FetchIntoLocal(repo string, params Params) (model.RepoInfo, error) {
	remote := strParam(params, "remote")
	remoteBranch := strParam(params, "remoteBranch")
	localBranch := strParam(params, "localBranch")
	if err := gitx.AssertSafeRef(remote, "remote"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(remoteBranch, "remote branch"); err != nil {
		return model.RepoInfo{}, err
	}
	if err := gitx.AssertSafeRef(localBranch, "local branch"); err != nil {
		return model.RepoInfo{}, err
	}
	spec := "refs/heads/" + remoteBranch + ":refs/heads/" + localBranch
	args := []string{"fetch"}
	if boolParam(params, "force") {
		args = append(args, "--force")
	}
	args = append(args, remote, spec)
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func stashSelector(params Params) string {
	selector := strParam(params, "selector")
	if selector == "" {
		selector = "stash@{0}"
	}
	return selector
}

func StashPush(repo string, params Params) (model.RepoInfo, error) {
	args := []string{"stash", "push"}
	if boolParam(params, "includeUntracked") {
		args = append(args, "-u")
	}
	if message := strParam(params, "message"); message != "" {
		if err := gitx.AssertSafeText(message, "stash message"); err != nil {
			return model.RepoInfo{}, err
		}
		args = append(args, "-m", message)
	}
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func StashApply(repo string, params Params) (model.RepoInfo, error) {
	selector := stashSelector(params)
	if err := gitx.AssertSafeRef(selector, "stash selector"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"stash", "apply"}
	if boolParam(params, "reinstateIndex") {
		args = append(args, "--index")
	}
	args = append(args, selector)
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func StashPop(repo string, params Params) (model.RepoInfo, error) {
	selector := stashSelector(params)
	if err := gitx.AssertSafeRef(selector, "stash selector"); err != nil {
		return model.RepoInfo{}, err
	}
	args := []string{"stash", "pop"}
	if boolParam(params, "reinstateIndex") {
		args = append(args, "--index")
	}
	args = append(args, selector)
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func StashDrop(repo string, params Params) (model.RepoInfo, error) {
	selector := stashSelector(params)
	if err := gitx.AssertSafeRef(selector, "stash selector"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"stash", "drop", selector}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func StashBranch(repo string, params Params) (model.RepoInfo, error) {
	name := strParam(params, "name")
	if err := gitx.AssertSafeRef(name, "branch name"); err != nil {
		return model.RepoInfo{}, err
	}
	selector := stashSelector(params)
	if err := gitx.AssertSafeRef(selector, "stash selector"); err != nil {
		return model.RepoInfo{}, err
	}
	if _, err := gitx.Run(repo, []string{"stash", "branch", name, selector}, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

func CleanUntracked(repo string, params Params) (model.RepoInfo, error) {
	args := []string{"clean", "-f"}
	directories := true
	if v, ok := params["directories"]; ok {
		if b, ok := v.(bool); ok && !b {
			directories = false
		}
	}
	if directories {
		args = append(args, "-d")
	}
	if _, err := gitx.Run(repo, args, nil); err != nil {
		return model.RepoInfo{}, err
	}
	return gitx.GetRepoInfo(repo)
}

type actionFunc func(repo string, params Params) (model.RepoInfo, error)

var actionMap = map[string]actionFunc{
	"checkout":           Checkout,
	"createBranch":       CreateBranch,
	"deleteBranch":       DeleteBranch,
	"renameBranch":       RenameBranch,
	"merge":              MergeRef,
	"rebase":             RebaseOnto,
	"reset":              ResetTo,
	"cherryPick":         CherryPick,
	"revert":             RevertCommit,
	"dropCommit":         DropCommit,
	"addTag":             AddTag,
	"deleteTag":          DeleteTag,
	"pushTag":            PushTag,
	"pushBranch":         PushBranch,
	"fetch":              FetchRemotes,
	"pull":               PullBranch,
	"deleteRemoteBranch": DeleteRemoteBranch,
	"fetchIntoLocal":     FetchIntoLocal,
	"stash":              StashPush,
	"stashApply":         StashApply,
	"stashPop":           StashPop,
	"stashDrop":          StashDrop,
	"stashBranch":        StashBranch,
	"clean":              CleanUntracked,
	"resetUncommitted": func(repo string, params Params) (model.RepoInfo, error) {
		mode := strParam(params, "mode")
		if mode == "" {
			mode = "mixed"
		}
		return ResetTo(repo, Params{"hash": "HEAD", "mode": mode})
	},
}

func RunAction(repo, action string, params Params) (model.RepoInfo, error) {
	fn, ok := actionMap[action]
	if !ok {
		return model.RepoInfo{}, gitx.NewError("unknown action: " + action)
	}
	if params == nil {
		params = Params{}
	}
	return fn(repo, params)
}
