package postgres

import (
	"context"

	"github.com/openchat/openchat/server/db/artifactreview"
	"github.com/openchat/openchat/server/store"
)

var _ store.ArtifactAnnotationAccessStore = (*Adapter)(nil)

func (a *Adapter) artifactReviewDB() artifactreview.DB {
	return artifactreview.DB{Conn: a.db, Postgres: true}
}

func (a *Adapter) DeleteArtifactAnnotationAccess(ctx context.Context, app string, agent int64) error {
	return a.artifactReviewDB().DeleteArtifactAnnotationAccess(ctx, app, agent)
}

func (a *Adapter) GetArtifactAnnotationMode(ctx context.Context, app string, agent int64) (string, error) {
	return a.artifactReviewDB().GetArtifactAnnotationMode(ctx, app, agent)
}

func (a *Adapter) SetArtifactAnnotationMode(ctx context.Context, app string, agent int64, mode string) error {
	return a.artifactReviewDB().SetArtifactAnnotationMode(ctx, app, agent, mode)
}

func (a *Adapter) GetArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64) (store.ArtifactAnnotationAccess, error) {
	return a.artifactReviewDB().GetArtifactAnnotationAccess(ctx, app, agent, viewer)
}

func (a *Adapter) ListArtifactAnnotationAccess(ctx context.Context, app string, agent int64) ([]store.ArtifactAnnotationAccess, error) {
	return a.artifactReviewDB().ListArtifactAnnotationAccess(ctx, app, agent)
}

func (a *Adapter) ChangeArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64, action, note string) (store.ArtifactAnnotationAccess, error) {
	return a.artifactReviewDB().ChangeArtifactAnnotationAccess(ctx, app, agent, viewer, action, note)
}

func (a *Adapter) OpenArtifactAnnotationGroup(ctx context.Context, app string, agent, viewer int64, manager bool) (int64, error) {
	return a.artifactReviewDB().OpenArtifactAnnotationGroup(ctx, app, agent, viewer, manager)
}
