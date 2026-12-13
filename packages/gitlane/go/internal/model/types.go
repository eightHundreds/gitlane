package model

// Uncommitted is the sentinel hash for the working-tree row.
const Uncommitted = "*"

const DefaultMaxCommits = 300

var GraphColours = []string{
	"#2563eb",
	"#db2777",
	"#16a34a",
	"#ea580c",
	"#7c3aed",
	"#dc2626",
	"#0891b2",
	"#c026d3",
	"#65a30d",
	"#c2410c",
	"#4f46e5",
	"#ca8a04",
}

type Grid struct {
	X       int `json:"x"`
	Y       int `json:"y"`
	OffsetX int `json:"offsetX"`
	OffsetY int `json:"offsetY"`
}

var GraphGrid = Grid{X: 16, Y: 24, OffsetX: 16, OffsetY: 12}

type FileChange struct {
	OldFilePath string `json:"oldFilePath"`
	NewFilePath string `json:"newFilePath"`
	Type        string `json:"type"`
	Additions   *int   `json:"additions"`
	Deletions   *int   `json:"deletions"`
}

type StashMeta struct {
	Selector string  `json:"selector"`
	BaseHash *string `json:"baseHash"`
}

type Commit struct {
	Hash             string      `json:"hash"`
	Parents          []string    `json:"parents"`
	Author           string      `json:"author"`
	Email            string      `json:"email"`
	Date             int64       `json:"date"`
	Message          string      `json:"message"`
	Heads            []string    `json:"heads"`
	Tags             []TagRef    `json:"tags"`
	Remotes          []RemoteRef `json:"remotes"`
	Stash            *StashMeta  `json:"stash"`
	UncommittedCount *int        `json:"uncommittedCount,omitempty"`
}

type TagRef struct {
	Name      string `json:"name"`
	Annotated bool   `json:"annotated"`
}

type RemoteRef struct {
	Name   string  `json:"name"`
	Remote *string `json:"remote"`
}

type StashRecord struct {
	Hash     string  `json:"hash"`
	Selector string  `json:"selector"`
	BaseHash *string `json:"baseHash"`
	Date     int64   `json:"date"`
	Author   string  `json:"author"`
	Email    string  `json:"email"`
	Message  string  `json:"message"`
}

type CommitDetails struct {
	Hash           string       `json:"hash"`
	Parents        []string     `json:"parents"`
	Author         string       `json:"author"`
	Email          string       `json:"email"`
	Date           int64        `json:"date"`
	Committer      string       `json:"committer"`
	CommitterEmail string       `json:"committerEmail"`
	CommitterDate  int64        `json:"committerDate"`
	Body           string       `json:"body"`
	FileChanges    []FileChange `json:"fileChanges"`
	FromHash       *string      `json:"fromHash"`
	ToHash         string       `json:"toHash"`
}

type RepoInfo struct {
	Repo        string  `json:"repo"`
	Head        *string `json:"head"`
	Branch      *string `json:"branch"`
	Detached    bool    `json:"detached"`
	Uncommitted int     `json:"uncommitted"`
}

type TagDetails struct {
	Name       string `json:"name"`
	Annotated  bool   `json:"annotated"`
	TagHash    string `json:"tagHash"`
	CommitHash string `json:"commitHash"`
	Tagger     string `json:"tagger"`
	Email      string `json:"email"`
	Date       int64  `json:"date"`
	Message    string `json:"message"`
}

type GraphPoint struct {
	X int `json:"x"`
	Y int `json:"y"`
}

type GraphLine struct {
	P1          GraphPoint `json:"p1"`
	P2          GraphPoint `json:"p2"`
	IsCommitted bool       `json:"isCommitted"`
	LockedFirst bool       `json:"lockedFirst"`
}

type GraphVertex struct {
	ID          int  `json:"id"`
	X           int  `json:"x"`
	Colour      int  `json:"colour"`
	IsCommitted bool `json:"isCommitted"`
	IsCurrent   bool `json:"isCurrent"`
	IsStash     bool `json:"isStash"`
}

type GraphBranch struct {
	Colour int         `json:"colour"`
	Lines  []GraphLine `json:"lines"`
}

type GraphLayout struct {
	Vertices   []GraphVertex `json:"vertices"`
	Branches   []GraphBranch `json:"branches"`
	LaneCount  int           `json:"laneCount"`
	GraphWidth int           `json:"graphWidth"`
	Grid       Grid          `json:"grid"`
	Colours    []string      `json:"colours"`
}
