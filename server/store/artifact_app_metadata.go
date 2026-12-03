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
// A row written by an instance that predated ownership has OwnerUID 0, which is
// unattributed rather than another account's: Ensure claims it for the owner it
// is given, and Delete removes it together with the application.
type ArtifactAppMetadataStore interface {
	ListArtifactAppMetadata(context.Context, int64) (map[string]ArtifactAppMetadata, error)
	// ListArtifactAppMetadataByAppIDs returns the rows for these app ids. A
	// gateway entry registered before ownership existed records no owner of its
	// own, and these rows are the only record of who owned it when it was
	// published: they are what keeps ownership fixed across a bot changing hands
	// (§9.1). The catalogue read passes every legacy id at once so the check
	// stays one query instead of one per entry.
	ListArtifactAppMetadataByAppIDs(context.Context, []string) (map[string]ArtifactAppMetadata, error)
	EnsureArtifactAppMetadata(context.Context, ArtifactAppMetadata) error
	UpdateArtifactAppMetadata(context.Context, ArtifactAppMetadata) error
	DeleteArtifactAppMetadata(context.Context, int64, string) error
}
