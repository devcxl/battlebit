package auth

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
	"time"

	mysqldriver "github.com/go-sql-driver/mysql"
)

// MySQLStore is the production Store backed by MySQL.
type MySQLStore struct {
	DB *sql.DB
}

func NewMySQLStore(db *sql.DB) *MySQLStore {
	return &MySQLStore{DB: db}
}

func (s *MySQLStore) CreateAccount(ctx context.Context, user *User, identity *LocalIdentity, profile *Profile) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO t_user (id, status, deleted) VALUES (?, ?, ?)`,
		user.ID, user.Status, user.Deleted); err != nil {
		return mapMySQLDuplicate(err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO t_user_identity (id, user_id, provider, identifier_hash, password_hash, status, deleted)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		identity.ID, identity.UserID, identity.Provider, identity.IdentifierHash,
		identity.PasswordHash, identity.Status, identity.Deleted); err != nil {
		return mapMySQLDuplicate(err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO t_player_profile (id, user_id, nickname, preferred_class, status, deleted)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		profile.ID, profile.UserID, profile.Nickname, profile.PreferredClass,
		profile.Status, profile.Deleted); err != nil {
		return mapMySQLDuplicate(err)
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return nil
}

func (s *MySQLStore) FindLocalIdentity(ctx context.Context, identifierHash string) (*LocalIdentity, error) {
	row := s.DB.QueryRowContext(ctx, `
		SELECT i.id, i.user_id, i.provider, i.identifier_hash, i.password_hash, i.status, i.deleted
		FROM t_user_identity i
		JOIN t_user u ON u.id = i.user_id
		WHERE i.provider = 'local' AND i.identifier_hash = ?
		  AND i.deleted = 0 AND i.status = 1 AND u.deleted = 0 AND u.status = 1
		LIMIT 1`, identifierHash)
	var ident LocalIdentity
	err := row.Scan(&ident.ID, &ident.UserID, &ident.Provider, &ident.IdentifierHash,
		&ident.PasswordHash, &ident.Status, &ident.Deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &ident, nil
}

func (s *MySQLStore) FindUserProfile(ctx context.Context, userID int64) (*Profile, error) {
	row := s.DB.QueryRowContext(ctx, `
		SELECT p.id, p.user_id, p.nickname, p.preferred_class, p.status, p.deleted
		FROM t_player_profile p
		JOIN t_user u ON u.id = p.user_id
		WHERE p.user_id = ? AND p.deleted = 0 AND p.status = 1
		  AND u.deleted = 0 AND u.status = 1
		LIMIT 1`, userID)
	var profile Profile
	err := row.Scan(&profile.ID, &profile.UserID, &profile.Nickname,
		&profile.PreferredClass, &profile.Status, &profile.Deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &profile, nil
}

func (s *MySQLStore) CreateRefreshToken(ctx context.Context, token *RefreshToken) error {
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO t_refresh_token
			(id, user_id, family_id, token_hash, replaced_by_id, user_agent, expire_time, revoked, status, deleted)
		VALUES (?, ?, ?, ?, NULLIF(?, 0), ?, ?, ?, ?, ?)`,
		token.ID, token.UserID, token.FamilyID, token.TokenHash, token.ReplacedByID,
		token.UserAgent, token.ExpireTime, boolToInt(token.Revoked), token.Status, token.Deleted)
	return err
}

func (s *MySQLStore) FindRefreshTokenByHash(ctx context.Context, tokenHash string) (*RefreshToken, error) {
	row := s.DB.QueryRowContext(ctx, `
		SELECT id, user_id, family_id, token_hash, replaced_by_id, user_agent,
		       expire_time, revoked, status, deleted
		FROM t_refresh_token
		WHERE token_hash = ? AND deleted = 0
		LIMIT 1`, tokenHash)
	var token RefreshToken
	var replacedBy sql.NullInt64
	var revoked int8
	err := row.Scan(&token.ID, &token.UserID, &token.FamilyID, &token.TokenHash,
		&replacedBy, &token.UserAgent, &token.ExpireTime, &revoked, &token.Status, &token.Deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if replacedBy.Valid {
		token.ReplacedByID = replacedBy.Int64
	}
	token.Revoked = revoked != 0
	return &token, nil
}

func (s *MySQLStore) RotateRefreshToken(ctx context.Context, oldID int64, next *RefreshToken, now time.Time) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE t_refresh_token
		SET revoked = 1, revoked_time = ?, replaced_by_id = ?, update_time = ?
		WHERE id = ? AND revoked = 0 AND deleted = 0 AND status = 1`,
		now, next.ID, now, oldID)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return ErrTokenAlreadyUsed
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO t_refresh_token
			(id, user_id, family_id, token_hash, replaced_by_id, user_agent, expire_time, revoked, status, deleted)
		VALUES (?, ?, ?, ?, NULL, ?, ?, 0, ?, ?)`,
		next.ID, next.UserID, next.FamilyID, next.TokenHash, next.UserAgent,
		next.ExpireTime, next.Status, next.Deleted); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *MySQLStore) RevokeFamily(ctx context.Context, familyID int64) error {
	_, err := s.DB.ExecContext(ctx, `
		UPDATE t_refresh_token
		SET revoked = 1, revoked_time = COALESCE(revoked_time, CURRENT_TIMESTAMP(6)), update_time = CURRENT_TIMESTAMP(6)
		WHERE family_id = ? AND revoked = 0 AND deleted = 0`, familyID)
	return err
}

func (s *MySQLStore) HasActiveSession(ctx context.Context, familyID, userID int64, now time.Time) (bool, error) {
	var count int
	err := s.DB.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM t_refresh_token
		WHERE family_id = ? AND user_id = ? AND revoked = 0 AND deleted = 0
		  AND status = 1 AND expire_time > ?`, familyID, userID, now).Scan(&count)
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

func (s *MySQLStore) CreateOAuthAccount(ctx context.Context, user *User, identity *OAuthIdentity, profile *Profile) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO t_user (id, status, deleted) VALUES (?, ?, ?)`,
		user.ID, user.Status, user.Deleted); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO t_user_identity (id, user_id, provider, identifier_hash, password_hash, status, deleted)
		 VALUES (?, ?, ?, ?, '', ?, ?)`,
		identity.ID, identity.UserID, identity.Provider, identity.SubjectHash,
		identity.Status, identity.Deleted); err != nil {
		if isDuplicateKey(err) {
			return ErrIdentityTaken
		}
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO t_player_profile (id, user_id, nickname, preferred_class, status, deleted)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		profile.ID, profile.UserID, profile.Nickname, profile.PreferredClass,
		profile.Status, profile.Deleted); err != nil {
		return mapMySQLDuplicate(err)
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return nil
}

func (s *MySQLStore) FindOAuthIdentity(ctx context.Context, provider, subjectHash string) (*OAuthIdentity, error) {
	row := s.DB.QueryRowContext(ctx, `
		SELECT i.id, i.user_id, i.provider, i.identifier_hash, i.status, i.deleted
		FROM t_user_identity i
		JOIN t_user u ON u.id = i.user_id
		WHERE i.provider = ? AND i.identifier_hash = ?
		  AND i.deleted = 0 AND i.status = 1 AND u.deleted = 0 AND u.status = 1
		LIMIT 1`, provider, subjectHash)
	var ident OAuthIdentity
	err := row.Scan(&ident.ID, &ident.UserID, &ident.Provider, &ident.SubjectHash, &ident.Status, &ident.Deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &ident, nil
}

func (s *MySQLStore) LinkOAuthIdentity(ctx context.Context, identity *OAuthIdentity) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var userStatus, userDeleted int8
	err = tx.QueryRowContext(ctx, `SELECT status, deleted FROM t_user WHERE id = ? FOR UPDATE`, identity.UserID).
		Scan(&userStatus, &userDeleted)
	if errors.Is(err, sql.ErrNoRows) || userStatus != 1 || userDeleted != 0 {
		return ErrNotFound
	}
	if err != nil {
		return err
	}

	var existingID, existingUserID int64
	var existingStatus, existingDeleted int8
	err = tx.QueryRowContext(ctx, `
		SELECT id, user_id, status, deleted
		FROM t_user_identity
		WHERE provider = ? AND identifier_hash = ?
		LIMIT 1 FOR UPDATE`, identity.Provider, identity.SubjectHash).
		Scan(&existingID, &existingUserID, &existingStatus, &existingDeleted)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO t_user_identity (id, user_id, provider, identifier_hash, password_hash, status, deleted)
			VALUES (?, ?, ?, ?, '', ?, ?)`,
			identity.ID, identity.UserID, identity.Provider, identity.SubjectHash,
			identity.Status, identity.Deleted); err != nil {
			if isDuplicateKey(err) {
				return ErrIdentityTaken
			}
			return err
		}
	case err != nil:
		return err
	default:
		if existingDeleted == 0 && existingStatus == 1 {
			if existingUserID == identity.UserID {
				return tx.Commit()
			}
			return ErrIdentityTaken
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE t_user_identity
			SET user_id = ?, password_hash = '', status = 1, deleted = 0, update_time = CURRENT_TIMESTAMP(6)
			WHERE id = ?`, identity.UserID, existingID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *MySQLStore) UnlinkOAuthIdentity(ctx context.Context, userID int64, provider string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, `
		SELECT id, provider
		FROM t_user_identity
		WHERE user_id = ? AND deleted = 0 AND status = 1
		FOR UPDATE`, userID)
	if err != nil {
		return err
	}
	var removeIDs []int64
	active := 0
	for rows.Next() {
		var id int64
		var p string
		if err := rows.Scan(&id, &p); err != nil {
			_ = rows.Close()
			return err
		}
		active++
		if p != ProviderLocal && p == provider {
			removeIDs = append(removeIDs, id)
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	if len(removeIDs) == 0 {
		return ErrIdentityNotFound
	}
	if len(removeIDs) >= active {
		return ErrLastIdentity
	}
	for _, id := range removeIDs {
		if _, err := tx.ExecContext(ctx, `
			UPDATE t_user_identity
			SET deleted = 1, status = 0, update_time = CURRENT_TIMESTAMP(6)
			WHERE id = ?`, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *MySQLStore) ListIdentities(ctx context.Context, userID int64) ([]IdentityInfo, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT provider, password_hash
		FROM t_user_identity
		WHERE user_id = ? AND deleted = 0 AND status = 1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byProvider := map[string]IdentityInfo{}
	for rows.Next() {
		var provider, passwordHash string
		if err := rows.Scan(&provider, &passwordHash); err != nil {
			return nil, err
		}
		info := byProvider[provider]
		info.Provider = provider
		if passwordHash != "" {
			info.HasPassword = true
		}
		byProvider[provider] = info
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]IdentityInfo, 0, len(byProvider))
	for _, info := range byProvider {
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Provider < out[j].Provider })
	return out, nil
}

func (s *MySQLStore) UpdateLocalPassword(ctx context.Context, userID int64, passwordHash string) error {
	var id int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT id FROM t_user_identity
		WHERE user_id = ? AND provider = 'local' AND deleted = 0 AND status = 1
		LIMIT 1`, userID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrLocalIdentityMissing
	}
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `
		UPDATE t_user_identity SET password_hash = ?, update_time = CURRENT_TIMESTAMP(6)
		WHERE id = ?`, passwordHash, id)
	return err
}

func mapMySQLDuplicate(err error) error {
	var mysqlErr *mysqldriver.MySQLError
	if errors.As(err, &mysqlErr) && mysqlErr.Number == 1062 {
		msg := strings.ToLower(mysqlErr.Message)
		switch {
		case strings.Contains(msg, "uk_profile_nickname") || strings.Contains(msg, "nickname"):
			return ErrNicknameTaken
		case strings.Contains(msg, "uk_identity_provider_identifier") || strings.Contains(msg, "identifier"):
			return ErrUsernameTaken
		}
	}
	return err
}

func (s *MySQLStore) FindLocalIdentityByUserID(ctx context.Context, userID int64) (*LocalIdentity, error) {
	row := s.DB.QueryRowContext(ctx, `
		SELECT i.id, i.user_id, i.provider, i.identifier_hash, i.password_hash, i.status, i.deleted
		FROM t_user_identity i
		JOIN t_user u ON u.id = i.user_id
		WHERE i.user_id = ? AND i.provider = 'local'
		  AND i.deleted = 0 AND i.status = 1 AND u.deleted = 0 AND u.status = 1
		LIMIT 1`, userID)
	var ident LocalIdentity
	err := row.Scan(&ident.ID, &ident.UserID, &ident.Provider, &ident.IdentifierHash,
		&ident.PasswordHash, &ident.Status, &ident.Deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrLocalIdentityMissing
	}
	if err != nil {
		return nil, err
	}
	return &ident, nil
}

func isDuplicateKey(err error) bool {
	var mysqlErr *mysqldriver.MySQLError
	return errors.As(err, &mysqlErr) && mysqlErr.Number == 1062
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

var _ Store = (*MySQLStore)(nil)
