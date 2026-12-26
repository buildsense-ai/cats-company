package types

// YearReview is the authenticated, user-scoped annual work summary.
// Private titles (projects, task titles, wiki titles) are included only for the
// authenticated owner so the client can toggle between full personal view and
// redacted public share view without an extra round-trip.
type YearReview struct {
	Year                int                    `json:"year"`
	Mode                string                 `json:"mode"` // "full" | "starter"
	GeneratedAt         string                 `json:"generated_at"`
	DisplayName         string                 `json:"display_name"`
	AvatarURL           string                 `json:"avatar_url,omitempty"`
	JoinedAt            string                 `json:"joined_at"`
	CompanionDays       int                    `json:"companion_days"`
	ActiveDays          int                    `json:"active_days"`
	LongestStreakDays   int                    `json:"longest_streak_days"`
	LateNightDays       int                    `json:"late_night_days"`
	UserMessages        int                    `json:"user_messages"`
	PartnerReplies      int                    `json:"partner_replies"`
	PrivateTasksCount   int                    `json:"private_tasks_count"`
	CollaborativeGroups int                    `json:"collaborative_groups"`
	PeakWindow          string                 `json:"peak_window,omitempty"`
	BusiestMonth        int                    `json:"busiest_month,omitempty"` // 1..12, 0 if none
	MonthlyActiveDays   []int                  `json:"monthly_active_days"`     // 12 elements (Jan..Dec)
	MonthlyTurns        []int                  `json:"monthly_turns"`           // 12 elements (Jan..Dec)
	ConnectedChannels   []string               `json:"connected_channels,omitempty"`
	TopPartner          *YearReviewPartner     `json:"top_partner,omitempty"`
	Archetype           YearReviewArchetype    `json:"archetype"`
	PartnerNote         string                 `json:"partner_note"`
	Chapters            []string               `json:"chapters"`
	Execution           YearReviewExecution    `json:"execution"`
	Deliverables        YearReviewDeliverables `json:"deliverables"`
	Memory              YearReviewMemory       `json:"memory"`
	Evolution           YearReviewEvolution    `json:"evolution"`
}

// YearReviewPartner describes the AI employee that collaborated most with the user.
type YearReviewPartner struct {
	UID         int64  `json:"uid"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	Role        string `json:"role,omitempty"`
	Turns       int    `json:"turns"`
	IsOwned     bool   `json:"is_owned"`
}

// YearReviewArchetype summarizes the user's primary collaboration style.
type YearReviewArchetype struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
}

// YearReviewExecution captures real tool and cross-environment actions executed for the user.
type YearReviewExecution struct {
	TotalToolCalls    int `json:"total_tool_calls"`
	FileActions       int `json:"file_actions"`
	CommandActions    int `json:"command_actions"`
	DelegationActions int `json:"delegation_actions"`
	MemoryActions     int `json:"memory_actions"`
	SurfaceActions    int `json:"surface_actions"`
	OtherActions      int `json:"other_actions"`
	RemoteTargetCalls int `json:"remote_target_calls"`
	AuthorizedDevices int `json:"authorized_devices"`
}

// YearReviewDeliverables counts tangible work outputs exchanged or revised in the year.
type YearReviewDeliverables struct {
	FilesCount        int      `json:"files_count"`
	ImagesCount       int      `json:"images_count"`
	VoiceCount        int      `json:"voice_count"`
	OfficeRevisions   int      `json:"office_revisions"`
	AnnotatedReviews  int      `json:"annotated_reviews"`
	ArtifactTagsCount int      `json:"artifact_tags_count"`
	ProjectsCount     int      `json:"projects_count"`
	ProjectNames      []string `json:"project_names,omitempty"`
	TaskHighlights    []string `json:"task_highlights,omitempty"`
}

// Total returns the combined deliverable interactions count.
func (d YearReviewDeliverables) Total() int {
	return d.FilesCount + d.ImagesCount + d.VoiceCount + d.OfficeRevisions + d.AnnotatedReviews + d.ArtifactTagsCount
}

// YearReviewMemory summarizes durable knowledge accumulated with the user's AI employee.
type YearReviewMemory struct {
	WikiCount  int      `json:"wiki_count"`
	WikiTitles []string `json:"wiki_titles,omitempty"`
}

// YearReviewEvolution tracks AI employee ownership, skill growth, and shared capabilities.
type YearReviewEvolution struct {
	OwnedBotsCount    int `json:"owned_bots_count"`
	SkillEvolutions   int `json:"skill_evolutions"`
	SkillPublications int `json:"skill_publications"`
}
