package store

import "context"

type ArtifactAnnotationGrantStore interface {
	ListArtifactAnnotationGrants(ctx context.Context, appID string, agentUID, ownerUID int64) (map[int64]bool, error)
	SetArtifactAnnotationGrant(ctx context.Context, appID string, agentUID, ownerUID, friendUID int64, granted bool) error
}
