import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export class QuizStore {
  constructor(databasePath) {
    const resolvedPath = databasePath || path.join(process.cwd(), 'data', 'quiz.db');
    mkdirSync(path.dirname(resolvedPath), { recursive: true });
    this.db = new DatabaseSync(resolvedPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS participants (
        id TEXT PRIMARY KEY,
        token TEXT NOT NULL UNIQUE,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        group_name TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        score_updated_at INTEGER NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        completed_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS participant_blocks (
        participant_id TEXT NOT NULL,
        block_index INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        deadline INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'saved', 'expired')),
        answers TEXT NOT NULL DEFAULT '{}',
        correct_count INTEGER,
        saved_at INTEGER,
        PRIMARY KEY (participant_id, block_index),
        FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_blocks_deadline
        ON participant_blocks (status, deadline);
      CREATE INDEX IF NOT EXISTS idx_participants_rating
        ON participants (score DESC, score_updated_at ASC, created_at ASC);
    `);
  }

  createParticipant({ id, token, firstName, lastName, groupName, now }) {
    this.db.prepare(`
      INSERT INTO participants
        (id, token, first_name, last_name, group_name, score_updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, token, firstName, lastName, groupName, now, now);
  }

  getParticipantByToken(token) {
    return this.db.prepare('SELECT * FROM participants WHERE token = ?').get(token);
  }

  getParticipant(id) {
    return this.db.prepare('SELECT * FROM participants WHERE id = ?').get(id);
  }

  getBlocks(participantId) {
    return this.db.prepare(`
      SELECT * FROM participant_blocks WHERE participant_id = ? ORDER BY block_index
    `).all(participantId);
  }

  getBlock(participantId, blockIndex) {
    return this.db.prepare(`
      SELECT * FROM participant_blocks WHERE participant_id = ? AND block_index = ?
    `).get(participantId, blockIndex);
  }

  getActiveBlock(participantId) {
    return this.db.prepare(`
      SELECT * FROM participant_blocks WHERE participant_id = ? AND status = 'active'
    `).get(participantId);
  }

  startBlock(participantId, blockIndex, now, deadline) {
    this.db.prepare(`
      INSERT INTO participant_blocks
        (participant_id, block_index, started_at, deadline, status)
      VALUES (?, ?, ?, ?, 'active')
    `).run(participantId, blockIndex, now, deadline);
  }

  saveDraft(participantId, blockIndex, answers) {
    this.db.prepare(`
      UPDATE participant_blocks SET answers = ?
      WHERE participant_id = ? AND block_index = ? AND status = 'active'
    `).run(JSON.stringify(answers), participantId, blockIndex);
  }

  completeBlock({ participantId, blockIndex, status, answers, correctCount, savedAt, finalBlock }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`
        UPDATE participant_blocks
        SET status = ?, answers = ?, correct_count = ?, saved_at = ?
        WHERE participant_id = ? AND block_index = ? AND status = 'active'
      `).run(status, JSON.stringify(answers), correctCount, savedAt, participantId, blockIndex);

      if (result.changes === 0) {
        this.db.exec('ROLLBACK');
        return false;
      }

      this.db.prepare(`
        UPDATE participants
        SET score = score + ?,
            score_updated_at = CASE WHEN ? > 0 THEN ? ELSE score_updated_at END,
            completed = CASE WHEN ? THEN 1 ELSE completed END,
            completed_at = CASE WHEN ? THEN ? ELSE completed_at END
        WHERE id = ?
      `).run(correctCount, correctCount, savedAt, finalBlock, finalBlock, savedAt, participantId);

      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getExpiredBlocks(now) {
    return this.db.prepare(`
      SELECT * FROM participant_blocks WHERE status = 'active' AND deadline <= ?
    `).all(now);
  }

  getLeaderboard() {
    return this.db.prepare(`
      SELECT first_name AS firstName, last_name AS lastName,
             group_name AS groupName, score, completed
      FROM participants
      ORDER BY score DESC, score_updated_at ASC, created_at ASC
      LIMIT 5
    `).all();
  }

  close() {
    this.db.close();
  }
}
