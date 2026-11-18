package store

import "context"

// ArtifactAppMetadata is separate from the gateway's tunnel configuration.
// OwnerUID is the human account that owns the artifact: permission checks and
// all store keys use it. AgentUID is the bot (or human) that published the app
// first; it is provenance only and never changes after the initial insert.
// CreatorUID is immutable; zero means a legacy app with unknown provenance.
type ArtifactAppMetadata struct {
	AppID       string `json:"app_id"`
	AgentUID    int64  `json:"agent_uid"`
	OwnerUID    int64  `json:"owner_uid"`
	CreatorUID  int64  `json:"creator_uid"`
	Title       string `json:"title"`
	Description string `json:"description"`
	IconURL     string `json:"icon_url"`
}

// ArtifactAppMetadataStore keys metadata by owner: the int64 arguments of List
// and Delete are owner account UIDs, and Update/Ensure match rows by
// ArtifactAppMetadata.OwnerUID. AgentUID stays the immutable first publisher.
type ArtifactAppMetadataStore interface {
	ListArtifactAppMetadata(context.Context, int64) (map[string]ArtifactAppMetadata, error)
	EnsureArtifactAppMetadata(context.Context, ArtifactAppMetadata) error
	UpdateArtifactAppMetadata(context.Context, ArtifactAppMetadata) error
	DeleteArtifactAppMetadata(context.Context, int64, string) error
}
