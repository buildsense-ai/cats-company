package store

import (
	"context"
	"errors"
)

var ErrArtifactAnnotationDecision = errors.New("annotation access has changed")

const (
	ArtifactAnnotationModeApproval = "approval"
	ArtifactAnnotationModeOpen     = "open"
)

type ArtifactAnnotationAccess struct {
	ViewerUID int64  `json:"viewer_uid"`
	Name      string `json:"name,omitempty"`
	Status    string `json:"status"`
	Note      string `json:"note,omitempty"`
	GroupID   int64  `json:"-"`
}

type ArtifactAnnotationAccessStore interface {
	GetArtifactAnnotationMode(ctx context.Context, app string, agent int64) (string, error)
	SetArtifactAnnotationMode(ctx context.Context, app string, agent int64, mode string) error
	GetArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64) (ArtifactAnnotationAccess, error)
	ListArtifactAnnotationAccess(ctx context.Context, app string, agent int64) ([]ArtifactAnnotationAccess, error)
	ChangeArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64, action, note string) (ArtifactAnnotationAccess, error)
	OpenArtifactAnnotationGroup(ctx context.Context, app string, agent, viewer int64, manager bool) (int64, error)
	DeleteArtifactAnnotationAccess(ctx context.Context, app string, agent int64) error
}
