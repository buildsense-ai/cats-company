package store

import (
	"context"
	"errors"
	"io"
	"time"
)

var ErrRecruitingApplicationNotFound = errors.New("recruiting application not found")
var ErrRecruitingSubmissionConflict = errors.New("recruiting submission key reused with different data")

type RecruitingAttachment struct {
	Index int    `json:"index"`
	Name  string `json:"name"`
	Size  int64  `json:"size"`
}

type RecruitingApplication struct {
	ID          string                 `json:"id"`
	JobID       string                 `json:"jobId"`
	JobTitle    string                 `json:"jobTitle"`
	Name        string                 `json:"name"`
	Country     string                 `json:"country"`
	Phone       string                 `json:"phone"`
	Email       string                 `json:"email"`
	GitHub      string                 `json:"github"`
	Strengths   string                 `json:"strengths"`
	Attachments []RecruitingAttachment `json:"attachments"`
	SubmittedAt time.Time              `json:"submittedAt"`
	Status      string                 `json:"status"`
}

type RecruitingSubmission struct {
	Application RecruitingApplication
	Fingerprint string
	OpenFiles   []func() (io.ReadCloser, error)
}

// RecruitingStore keeps applications and their private attachments in one
// transaction. Repeating an identical submission returns false without writing.
type RecruitingStore interface {
	SaveRecruitingApplication(context.Context, RecruitingSubmission) (bool, error)
	ListRecruitingApplications(context.Context) ([]RecruitingApplication, error)
	UpdateRecruitingApplicationStatus(context.Context, string, string, int64) (RecruitingApplication, error)
	ReadRecruitingAttachment(context.Context, string, int) (RecruitingAttachment, []byte, error)
}
