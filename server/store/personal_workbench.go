package store

import "context"

type PersonalWorkbenchDefinition struct {
	DeviceAliases map[string]string `json:"deviceAliases,omitempty"`
	Title         string            `json:"title"`
	Bio           string            `json:"bio"`
	Layout        string            `json:"layout"`
	HiddenIDs     []string          `json:"hiddenIds"`
	Modules       []string          `json:"modules"`
	Shortcuts     []string          `json:"shortcuts"`
	FavoriteIDs   []string          `json:"favoriteIds"`
}

type PersonalWorkbench struct {
	ID         string                      `json:"id"`
	Revision   int64                       `json:"revision"`
	Definition PersonalWorkbenchDefinition `json:"definition"`
}

type PersonalWorkbenchStore interface {
	GetPersonalWorkbench(ctx context.Context, ownerUID int64) (PersonalWorkbench, error)
	CreatePersonalWorkbench(ctx context.Context, ownerUID int64, app PersonalWorkbench) error
	SavePersonalWorkbench(ctx context.Context, ownerUID int64, app PersonalWorkbench) (bool, error)
}
