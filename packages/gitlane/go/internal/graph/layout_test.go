package graph

import (
	"fmt"
	"testing"

	"gitlane/internal/model"
)

func commit(hash string, parents ...string) model.Commit {
	return model.Commit{Hash: hash, Parents: parents}
}

func stash(hash string, base string) model.Commit {
	return model.Commit{
		Hash: hash, Parents: []string{base},
		Stash: &model.StashMeta{Selector: "stash@{0}", BaseHash: &base},
	}
}

func ptr(s string) *string { return &s }

type point struct{ x, y int }

func pt(p model.GraphPoint) point { return point{p.X, p.Y} }

func validLayout(t *testing.T, commits []model.Commit, layout model.GraphLayout, label string) {
	t.Helper()
	if len(layout.Vertices) != len(commits) {
		t.Fatalf("%s: vertex count %d != %d", label, len(layout.Vertices), len(commits))
	}
	lookup := map[string]int{}
	for i, c := range commits {
		lookup[c.Hash] = i
	}
	vertexAt := map[point]int{}
	for i, v := range layout.Vertices {
		if v.ID != i {
			t.Fatalf("%s: vertex id %d != %d", label, v.ID, i)
		}
		if v.X < 0 || v.X >= layout.LaneCount {
			t.Fatalf("%s: vertex %d x=%d out of range 0..%d", label, i, v.X, layout.LaneCount-1)
		}
		key := point{v.X, i}
		if _, ok := vertexAt[key]; ok {
			t.Fatalf("%s: duplicate vertex at %v", label, key)
		}
		vertexAt[key] = i
	}
	minWidth := 2*layout.Grid.OffsetX + layout.LaneCount - 1
	if layout.LaneCount < 1 {
		minWidth = 2 * layout.Grid.OffsetX
	} else {
		minWidth = 2*layout.Grid.OffsetX + (layout.LaneCount-1)*layout.Grid.X
	}
	if layout.GraphWidth < minWidth {
		t.Fatalf("%s: graphWidth %d too narrow for %d lanes", label, layout.GraphWidth, layout.LaneCount)
	}

	for _, branch := range layout.Branches {
		for _, line := range branch.Lines {
			p1, p2 := line.P1, line.P2
			if p1.X < 0 || p1.X >= layout.LaneCount || p2.X < 0 || p2.X >= layout.LaneCount {
				t.Fatalf("%s: line x out of range %v->%v", label, p1, p2)
			}
			if p1.Y < 0 || p1.Y >= len(commits) || p2.Y < 0 || p2.Y >= len(commits) {
				t.Fatalf("%s: line y out of range %v->%v", label, p1, p2)
			}
			if p1.Y >= p2.Y {
				t.Fatalf("%s: segment must go downward %v->%v", label, p1, p2)
			}
			if p1.X != p2.X {
				if p2.Y != p1.Y+1 {
					t.Fatalf("%s: curved segment must span one row %v->%v", label, p1, p2)
				}
			} else {
				for y := p1.Y + 1; y < p2.Y; y++ {
					if _, ok := vertexAt[point{p1.X, y}]; ok {
						t.Fatalf("%s: vertical line %v->%v collides with vertex at (%d,%d)", label, p1, p2, p1.X, y)
					}
				}
			}
		}
	}

	for i, c := range commits {
		seen := map[string]bool{}
		for _, parentHash := range c.Parents {
			pi, ok := lookup[parentHash]
			if !ok || pi <= i || seen[parentHash] {
				continue
			}
			seen[parentHash] = true
			start := point{layout.Vertices[i].X, i}
			end := point{layout.Vertices[pi].X, pi}
			if !hasPath(layout, start, end, vertexAt) {
				t.Fatalf("%s: missing path from commit %d (%s) at %v to parent %d (%s) at %v", label, i, c.Hash, start, pi, parentHash, end)
			}
		}
		if c.Stash != nil && len(c.Parents) > 0 {
			if bi, ok := lookup[c.Parents[0]]; ok && bi > i {
				if layout.Vertices[i].X == layout.Vertices[bi].X {
					t.Fatalf("%s: stash %d shares lane with base %d", label, i, bi)
				}
				if layout.Vertices[i].Colour == layout.Vertices[bi].Colour {
					t.Fatalf("%s: stash %d shares colour with base %d", label, i, bi)
				}
			}
		}
	}
}

func hasPath(layout model.GraphLayout, start, end point, vertices map[point]int) bool {
	for _, branch := range layout.Branches {
		adj := map[point][]point{}
		for _, line := range branch.Lines {
			if line.P1.X == line.P2.X {
				for y := line.P1.Y; y < line.P2.Y; y++ {
					a, b := point{line.P1.X, y}, point{line.P1.X, y + 1}
					adj[a] = append(adj[a], b)
				}
			} else {
				adj[pt(line.P1)] = append(adj[pt(line.P1)], pt(line.P2))
			}
		}
		visited := map[point]bool{start: true}
		stack := []point{start}
		for len(stack) > 0 {
			cur := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if cur == end {
				return true
			}
			for _, next := range adj[cur] {
				if visited[next] {
					continue
				}
				if next != end {
					if _, isVertex := vertices[next]; isVertex {
						continue
					}
				}
				visited[next] = true
				stack = append(stack, next)
			}
		}
	}
	return false
}

func TestLayoutBranchAndMerge(t *testing.T) {
	commits := []model.Commit{
		commit("m", "t", "f"),
		commit("t", "i"),
		commit("f", "i"),
		commit("i"),
	}
	layout := LayoutGraph(commits, ptr("m"))
	validLayout(t, commits, layout, "branch+merge")
	if layout.LaneCount <= 1 {
		t.Fatalf("expected multiple lanes, got %d", layout.LaneCount)
	}
	if !layout.Vertices[0].IsCurrent {
		t.Fatal("first vertex should be current")
	}
	fColour := layout.Vertices[2].Colour
	if fColour == layout.Vertices[0].Colour {
		t.Fatal("merge parent should get its own colour")
	}
	var branchOut, mergeIn *model.GraphLine
	for _, branch := range layout.Branches {
		if branch.Colour != fColour {
			continue
		}
		for i := range branch.Lines {
			line := &branch.Lines[i]
			if line.P1.Y == 0 && line.P2.Y == 1 {
				branchOut = line
			}
			if line.P1.Y == 2 && line.P2.Y == 3 {
				mergeIn = line
			}
		}
	}
	if branchOut == nil || !branchOut.LockedFirst {
		t.Fatal("merge-out edge should be lockedFirst")
	}
	if mergeIn == nil || mergeIn.LockedFirst {
		t.Fatal("merge-in edge should not be lockedFirst")
	}
}

func TestLayoutStashSideLane(t *testing.T) {
	commits := []model.Commit{
		stash("s", "b"),
		commit("b", "a"),
		commit("a"),
	}
	layout := LayoutGraph(commits, ptr("b"))
	validLayout(t, commits, layout, "stash")
	if !layout.Vertices[0].IsStash || layout.Vertices[1].IsStash {
		t.Fatal("stash flags wrong")
	}
	if layout.Vertices[1].X != 0 || layout.Vertices[2].X != 0 {
		t.Fatal("base should stay on lane 0")
	}
	if layout.Vertices[0].X != 1 {
		t.Fatalf("stash should sit on lane 1, got %d", layout.Vertices[0].X)
	}
}

func TestLayoutMultipleStashes(t *testing.T) {
	commits := []model.Commit{
		stash("s0", "b"),
		stash("s1", "b"),
		commit("b", "a"),
		commit("a"),
	}
	layout := LayoutGraph(commits, ptr("b"))
	validLayout(t, commits, layout, "multi-stash")
	if layout.Vertices[2].X != 0 || layout.Vertices[3].X != 0 {
		t.Fatal("base lane should be 0")
	}
	if layout.Vertices[0].X == 0 || layout.Vertices[1].X == 0 {
		t.Fatal("stashes must not use lane 0")
	}
	if layout.Vertices[0].X == layout.Vertices[1].X {
		t.Fatal("stashes must use distinct lanes")
	}
}

func TestLayoutStashDoesNotHijackRightBranch(t *testing.T) {
	commits := []model.Commit{
		commit("m1", "m0"),
		commit("c", "b"),
		commit("m0"),
		stash("s", "b"),
		commit("b", "a"),
		commit("a"),
	}
	layout := LayoutGraph(commits, ptr("m1"))
	validLayout(t, commits, layout, "stash-free-lane")
	if layout.Vertices[1].X != 1 || layout.Vertices[4].X != 1 || layout.Vertices[5].X != 1 {
		t.Fatalf("right branch should stay on lane 1: %d %d %d", layout.Vertices[1].X, layout.Vertices[4].X, layout.Vertices[5].X)
	}
	if layout.Vertices[3].X != 0 {
		t.Fatalf("stash should take free lane 0, got %d", layout.Vertices[3].X)
	}
}

func TestLayoutUncommittedPlusStash(t *testing.T) {
	commits := []model.Commit{
		commit("*", "b"),
		stash("s", "b"),
		commit("b", "a"),
		commit("a"),
	}
	layout := LayoutGraph(commits, ptr("b"))
	validLayout(t, commits, layout, "uncommitted+stash")
	if layout.Vertices[0].X != 0 || layout.Vertices[2].X != 0 {
		t.Fatal("uncommitted row and base should be lane 0")
	}
	if layout.Vertices[1].X != 1 {
		t.Fatalf("stash should be lane 1, got %d", layout.Vertices[1].X)
	}
	foundDashed, foundSolid := false, false
	for _, branch := range layout.Branches {
		if branch.Colour != layout.Vertices[0].Colour {
			continue
		}
		for _, line := range branch.Lines {
			if line.P1.Y == 0 && line.P2.Y == 2 && !line.IsCommitted {
				foundDashed = true
			}
			if line.P1.Y == 2 && line.P2.Y == 3 && line.IsCommitted {
				foundSolid = true
			}
		}
	}
	if !foundDashed || !foundSolid {
		t.Fatal("uncommitted lane should be dashed to base then solid")
	}
}

func TestLayoutDivergingBranches(t *testing.T) {
	commits := []model.Commit{
		commit("m2", "m1"),
		commit("f1", "base"),
		commit("m1", "base"),
		commit("base"),
	}
	layout := LayoutGraph(commits, ptr("m2"))
	validLayout(t, commits, layout, "diverging")
	fColour := layout.Vertices[1].Colour
	vertical, curve := false, false
	for _, branch := range layout.Branches {
		if branch.Colour != fColour {
			continue
		}
		for _, line := range branch.Lines {
			if line.P1.X == 1 && line.P1.Y == 1 && line.P2.X == 1 && line.P2.Y == 2 {
				vertical = true
			}
			if line.P1.X == 1 && line.P1.Y == 2 && line.P2.X == 0 && line.P2.Y == 3 && !line.LockedFirst {
				curve = true
			}
		}
	}
	if !vertical || !curve {
		t.Fatal("diverging branch should drop then curve into base")
	}
}

func TestLayoutFilteredUncommittedReservedLane(t *testing.T) {
	commits := []model.Commit{
		commit("*", "h"),
		commit("f1", "base"),
		commit("base"),
	}
	layout := LayoutGraph(commits, ptr("h"))
	validLayout(t, commits, layout, "filtered-uncommitted")
	if layout.Vertices[0].X != 0 || layout.Vertices[1].X != 1 {
		t.Fatal("working tree lane must be reserved while branch starts at lane 1")
	}
	for _, branch := range layout.Branches {
		for _, line := range branch.Lines {
			if line.P1.X == 0 && line.P1.Y == 0 {
				t.Fatal("no edge may leave the detached working-tree row")
			}
		}
	}
}

func TestLayoutHardCases(t *testing.T) {
	cases := map[string][]model.Commit{
		"criss-cross": {
			commit("a", "c", "d"),
			commit("b", "d", "c"),
			commit("c", "r"),
			commit("d", "r"),
			commit("r"),
		},
		"diamond": {
			commit("m", "t", "p"),
			commit("t", "p"),
			commit("p"),
		},
		"octopus": {
			commit("o", "p1", "p2", "p3", "p4"),
			commit("p1", "r"),
			commit("p2", "r"),
			commit("p3", "r"),
			commit("p4", "r"),
			commit("r"),
		},
		"uncommitted-merged": {
			commit("*", "h"),
			commit("b", "b1", "h"),
			commit("b1", "r"),
			commit("h", "r"),
			commit("r"),
		},
		"orphans": {
			commit("*", "outside"),
			commit("a"),
			commit("b"),
			commit("c", "d", "d"),
			commit("d"),
		},
	}
	for name, commits := range cases {
		validLayout(t, commits, LayoutGraph(commits, nil), name)
	}
}

func TestLayoutRandomDAGs(t *testing.T) {
	seed := uint32(0x5eed1234)
	rand := func() float64 {
		seed = seed*1664525 + 1013904223
		return float64(seed) / float64(1<<32)
	}
	randInt := func(max int) int { return int(rand() * float64(max)) }

	for trial := 0; trial < 200; trial++ {
		baseCount := 1 + randInt(20)
		log := make([]model.Commit, 0, baseCount)
		for i := 0; i < baseCount; i++ {
			hash := fmt.Sprintf("c%d", i)
			parents := []string{}
			if i < baseCount-1 {
				roll := rand()
				parentCount := 0
				if roll >= 0.1 && roll < 0.72 {
					parentCount = 1
				} else if roll >= 0.72 && roll < 0.94 {
					parentCount = 2
				} else if roll >= 0.94 {
					parentCount = 3
				}
				for p := 0; p < parentCount; p++ {
					span := baseCount - 1 - i
					if span > 6 {
						span = 6
					}
					pi := i + 1 + randInt(span)
					ph := fmt.Sprintf("c%d", pi)
					duplicate := false
					for _, existing := range parents {
						if existing == ph {
							duplicate = true
							break
						}
					}
					if !duplicate {
						parents = append(parents, ph)
					}
				}
			}
			log = append(log, model.Commit{Hash: hash, Parents: parents})
		}

		stashCount := randInt(5)
		stashesByBase := map[string][]model.Commit{}
		for s := 0; s < stashCount; s++ {
			base := log[randInt(len(log))].Hash
			selector := fmt.Sprintf("stash@{%d}", s)
			stashesByBase[base] = append(stashesByBase[base], model.Commit{
				Hash: fmt.Sprintf("s%d", s), Parents: []string{base},
				Stash: &model.StashMeta{Selector: selector, BaseHash: &base},
			})
		}

		commits := []model.Commit{}
		head := log[randInt(len(log))].Hash
		if rand() < 0.4 {
			commits = append(commits, commit("*", head))
		}
		for _, c := range log {
			commits = append(commits, stashesByBase[c.Hash]...)
			commits = append(commits, c)
		}
		validLayout(t, commits, LayoutGraph(commits, &head), fmt.Sprintf("fuzz-%d", trial))
	}
}
