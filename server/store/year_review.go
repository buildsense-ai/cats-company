package store

import (
	"context"
	"time"
)

// YearReviewPartnerBot holds minimal metadata for an AI employee involved in a user's topics.
type YearReviewPartnerBot struct {
	UID         int64
	DisplayName string
	AvatarURL   string
	Role        string
	IsOwned     bool
}

// YearReviewMessageFact is one bounded message row inside a topic the user participates in.
type YearReviewMessageFact struct {
	ID            int64
	TopicID       string
	IsPrivateTask bool
	FromUID       int64
	IsBotSender   bool
	ReplyTo       int64
	Content       string
	MsgType       string
	ContentBlocks []byte
	Metadata      []byte
	CreatedAt     time.Time
}

// YearReviewRawFacts bundles indexed database facts for a single user and year window.
type YearReviewRawFacts struct {
	LinkedActorUIDs     []int64
	ConnectedChannels   []string
	AuthorizedDeviceID  []string
	OwnedBots           []YearReviewPartnerBot
	PartnerBots         map[int64]YearReviewPartnerBot
	ProjectsCount       int
	ProjectNames        []string
	PrivateTasksCount   int
	PrivateTaskTitles   []string
	CollaborativeGroups int
	OfficeRevisions     int
	ArtifactTagsCount   int
	WikiCount           int
	WikiTitles          []string
	SkillEvolutions     int
	SkillPublications   int
	Messages            []YearReviewMessageFact
}

// YearReviewStore is an optional Store capability for loading annual work facts
// through indexed topic/owner queries without full-table scans.
type YearReviewStore interface {
	LoadYearReviewFacts(ctx context.Context, uid int64, start, end time.Time) (*YearReviewRawFacts, error)
}
