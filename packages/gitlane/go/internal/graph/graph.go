package graph

import (
	"sort"

	"gitlane/internal/model"
)

type RepoRefs struct {
	Head    *string
	Heads   []NamedHash
	Tags    []TagHash
	Remotes []NamedHash
}

type NamedHash struct {
	Hash string
	Name string
}

type TagHash struct {
	Hash      string
	Name      string
	Annotated bool
}

func commitRow(fields model.Commit) model.Commit {
	row := fields
	if row.Parents == nil {
		row.Parents = []string{}
	}
	if row.Heads == nil {
		row.Heads = []string{}
	} else {
		row.Heads = append([]string{}, row.Heads...)
	}
	if row.Tags == nil {
		row.Tags = []model.TagRef{}
	} else {
		row.Tags = append([]model.TagRef{}, row.Tags...)
	}
	if row.Remotes == nil {
		row.Remotes = []model.RemoteRef{}
	} else {
		row.Remotes = append([]model.RemoteRef{}, row.Remotes...)
	}
	return row
}

func stashMeta(stash model.StashRecord) *model.StashMeta {
	return &model.StashMeta{Selector: stash.Selector, BaseHash: stash.BaseHash}
}

func stashCommit(stash model.StashRecord) model.Commit {
	parents := []string{}
	if stash.BaseHash != nil {
		parents = []string{*stash.BaseHash}
	}
	return commitRow(model.Commit{
		Hash:    stash.Hash,
		Parents: parents,
		Author:  stash.Author,
		Email:   stash.Email,
		Date:    stash.Date,
		Message: stash.Message,
		Stash:   stashMeta(stash),
	})
}

// InsertStashes places stash rows immediately above their base commit.
func InsertStashes(logCommits []model.Commit, stashList []model.StashRecord, uncommitted *model.Commit) []model.Commit {
	inLog := make(map[string]bool, len(logCommits))
	for _, c := range logCommits {
		inLog[c.Hash] = true
	}
	stashByHash := make(map[string]model.StashRecord, len(stashList))
	byBase := make(map[string][]model.StashRecord)
	baseOrder := []string{}
	for _, stash := range stashList {
		stashByHash[stash.Hash] = stash
		if stash.BaseHash == nil {
			continue
		}
		if _, ok := byBase[*stash.BaseHash]; !ok {
			baseOrder = append(baseOrder, *stash.BaseHash)
		}
		byBase[*stash.BaseHash] = append(byBase[*stash.BaseHash], stash)
	}
	for _, base := range baseOrder {
		group := byBase[base]
		sort.SliceStable(group, func(i, j int) bool { return group[i].Date > group[j].Date })
	}
	out := []model.Commit{}
	if uncommitted != nil {
		out = append(out, *uncommitted)
	}
	for _, commit := range logCommits {
		for _, stash := range byBase[commit.Hash] {
			if inLog[stash.Hash] {
				continue
			}
			out = append(out, stashCommit(stash))
		}
		if meta, ok := stashByHash[commit.Hash]; ok {
			parents := commit.Parents
			if meta.BaseHash != nil {
				parents = []string{*meta.BaseHash}
			}
			row := commit
			row.Parents = parents
			row.Stash = stashMeta(meta)
			out = append(out, commitRow(row))
		} else {
			out = append(out, commitRow(commit))
		}
	}
	return out
}

func AttachRefs(commits []model.Commit, refs RepoRefs, showTags, showRemoteBranches bool) []model.Commit {
	lookup := make(map[string]int, len(commits))
	for i, c := range commits {
		lookup[c.Hash] = i
	}
	for _, h := range refs.Heads {
		if i, ok := lookup[h.Hash]; ok {
			commits[i].Heads = append(commits[i].Heads, h.Name)
		}
	}
	if showTags {
		for _, t := range refs.Tags {
			if i, ok := lookup[t.Hash]; ok {
				commits[i].Tags = append(commits[i].Tags, model.TagRef{Name: t.Name, Annotated: t.Annotated})
			}
		}
	}
	if showRemoteBranches {
		for _, r := range refs.Remotes {
			if i, ok := lookup[r.Hash]; ok {
				var remote *string
				for p := 0; p < len(r.Name); p++ {
					if r.Name[p] == '/' {
						name := r.Name[:p]
						remote = &name
						break
					}
				}
				commits[i].Remotes = append(commits[i].Remotes, model.RemoteRef{Name: r.Name, Remote: remote})
			}
		}
	}
	return commits
}

func AssembleCommitGraph(logCommits []model.Commit, stashList []model.StashRecord, uncommitted *model.Commit, refs RepoRefs, showTags, showRemoteBranches bool) ([]model.Commit, model.GraphLayout) {
	commits := InsertStashes(logCommits, stashList, uncommitted)
	commits = AttachRefs(commits, refs, showTags, showRemoteBranches)
	return commits, LayoutGraph(commits, refs.Head)
}

func UncommittedCommit(head *string, count int, now int64) model.Commit {
	parents := []string{}
	if head != nil {
		parents = []string{*head}
	}
	return commitRow(model.Commit{
		Hash:             model.Uncommitted,
		Parents:          parents,
		Author:           "*",
		Date:             now,
		Message:          "Uncommitted Changes (" + itoa(count) + ")",
		UncommittedCount: &count,
	})
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

type lane struct {
	hash           *string
	colour         int
	isStash        bool
	fromY          int
	isCommitted    bool
	hasPendingEdge bool
	reserved       bool
}

type lineStore struct {
	order    []int
	byColour map[int][]model.GraphLine
}

func newLineStore() *lineStore {
	return &lineStore{byColour: map[int][]model.GraphLine{}}
}

func (s *lineStore) add(colour int, p1, p2 model.GraphPoint, isCommitted, lockedFirst bool) {
	if _, ok := s.byColour[colour]; !ok {
		s.order = append(s.order, colour)
	}
	s.byColour[colour] = append(s.byColour[colour], model.GraphLine{
		P1: p1, P2: p2, IsCommitted: isCommitted, LockedFirst: lockedFirst,
	})
}

func emptyLayout() model.GraphLayout {
	return model.GraphLayout{
		Vertices:   []model.GraphVertex{},
		Branches:   []model.GraphBranch{},
		LaneCount:  0,
		GraphWidth: model.GraphGrid.OffsetX * 2,
		Grid:       model.GraphGrid,
		Colours:    append([]string{}, model.GraphColours...),
	}
}

// LayoutGraph assigns columns (lanes) and polyline segments for a newest-first commit DAG.
func LayoutGraph(commits []model.Commit, head *string) model.GraphLayout {
	if len(commits) == 0 {
		return emptyLayout()
	}
	n := len(commits)
	lookup := make(map[string]int, n)
	for i, c := range commits {
		lookup[c.Hash] = i
	}
	lanes := []lane{}
	nextColour := 0
	xOf := make([]int, n)
	colourOf := make([]int, n)
	lines := newLineStore()

	allocateLane := func(hash *string, isStash bool, fromY int, isCommitted, hasPendingEdge bool) int {
		hole := -1
		for i := range lanes {
			if lanes[i].hash == nil && !lanes[i].reserved {
				hole = i
				break
			}
		}
		colour := nextColour
		nextColour++
		entry := lane{
			hash: hash, colour: colour, isStash: isStash, fromY: fromY,
			isCommitted: isCommitted, hasPendingEdge: hasPendingEdge,
		}
		if hole >= 0 {
			lanes[hole] = entry
			return hole
		}
		lanes = append(lanes, entry)
		return len(lanes) - 1
	}

	freeLane := func(x int) {
		lanes[x].hash = nil
		lanes[x].isStash = false
		lanes[x].hasPendingEdge = false
	}

	findNonStashLane := func(hash string) int {
		for i := range lanes {
			if lanes[i].hash != nil && *lanes[i].hash == hash && !lanes[i].isStash {
				return i
			}
		}
		return -1
	}

	uniqueParents := func(raw []string, selfIdx int) []string {
		seen := map[string]bool{}
		out := []string{}
		for _, p := range raw {
			pi, ok := lookup[p]
			if ok && pi > selfIdx && !seen[p] {
				seen[p] = true
				out = append(out, p)
			}
		}
		return out
	}

	for i := 0; i < n; i++ {
		commit := commits[i]
		isCommitted := commit.Hash != model.Uncommitted
		isStash := commit.Stash != nil
		parents := uniqueParents(commit.Parents, i)

		if isStash && len(parents) > 0 && findNonStashLane(parents[0]) < 0 {
			hash := parents[0]
			allocateLane(&hash, false, 0, true, false)
		}

		x := -1
		if !isStash {
			x = findNonStashLane(commit.Hash)
		}
		if x < 0 {
			hash := commit.Hash
			x = allocateLane(&hash, isStash, i, isCommitted, false)
		}

		primary := &lanes[x]
		xOf[i] = x
		colourOf[i] = primary.colour

		if primary.hash != nil && *primary.hash == commit.Hash && primary.hasPendingEdge && primary.fromY < i {
			lines.add(primary.colour, model.GraphPoint{X: x, Y: primary.fromY}, model.GraphPoint{X: x, Y: i}, primary.isCommitted, false)
		}

		for j := 0; j < len(lanes); j++ {
			if j == x || lanes[j].hash == nil || *lanes[j].hash != commit.Hash {
				continue
			}
			other := &lanes[j]
			if other.hasPendingEdge && other.fromY < i {
				if other.fromY < i-1 {
					lines.add(other.colour, model.GraphPoint{X: j, Y: other.fromY}, model.GraphPoint{X: j, Y: i - 1}, other.isCommitted, false)
				}
				lines.add(other.colour, model.GraphPoint{X: j, Y: i - 1}, model.GraphPoint{X: x, Y: i}, other.isCommitted, false)
			}
			freeLane(j)
		}

		if len(parents) == 0 {
			freeLane(x)
			if !isCommitted {
				lanes[x].reserved = true
			}
		} else {
			lanes[x].hash = &parents[0]
			lanes[x].isStash = isStash
			lanes[x].fromY = i
			lanes[x].isCommitted = isCommitted
			lanes[x].hasPendingEdge = true

			for p := 1; p < len(parents); p++ {
				parentHash := parents[p]
				existing := findNonStashLane(parentHash)
				if existing >= 0 {
					target := &lanes[existing]
					lines.add(target.colour, model.GraphPoint{X: x, Y: i}, model.GraphPoint{X: existing, Y: i + 1}, isCommitted, true)
					if !target.hasPendingEdge {
						target.hasPendingEdge = true
						target.fromY = i + 1
						target.isCommitted = isCommitted
					} else if !target.isCommitted && isCommitted && target.fromY < i+1 {
						lines.add(target.colour, model.GraphPoint{X: existing, Y: target.fromY}, model.GraphPoint{X: existing, Y: i + 1}, false, false)
						target.fromY = i + 1
						target.isCommitted = true
					}
				} else {
					hash := parentHash
					m := allocateLane(&hash, false, i+1, isCommitted, true)
					lines.add(lanes[m].colour, model.GraphPoint{X: x, Y: i}, model.GraphPoint{X: m, Y: i + 1}, isCommitted, true)
				}
			}
		}
	}

	maxX := 0
	for _, x := range xOf {
		if x > maxX {
			maxX = x
		}
	}
	for _, linesForColour := range lines.byColour {
		for _, line := range linesForColour {
			if line.P1.X > maxX {
				maxX = line.P1.X
			}
			if line.P2.X > maxX {
				maxX = line.P2.X
			}
		}
	}
	laneCount := maxX + 1
	if laneCount < 1 {
		laneCount = 1
	}

	vertices := make([]model.GraphVertex, n)
	for i, c := range commits {
		vertices[i] = model.GraphVertex{
			ID:          i,
			X:           xOf[i],
			Colour:      colourOf[i],
			IsCommitted: c.Hash != model.Uncommitted,
			IsCurrent:   (head != nil && c.Hash == *head) || (head == nil && i == 0 && c.Hash == model.Uncommitted),
			IsStash:     c.Stash != nil,
		}
	}

	branches := make([]model.GraphBranch, 0, len(lines.order))
	for _, colour := range lines.order {
		branches = append(branches, model.GraphBranch{Colour: colour, Lines: lines.byColour[colour]})
	}

	return model.GraphLayout{
		Vertices:   vertices,
		Branches:   branches,
		LaneCount:  laneCount,
		GraphWidth: 2*model.GraphGrid.OffsetX + maxInt(0, laneCount-1)*model.GraphGrid.X,
		Grid:       model.GraphGrid,
		Colours:    append([]string{}, model.GraphColours...),
	}
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
