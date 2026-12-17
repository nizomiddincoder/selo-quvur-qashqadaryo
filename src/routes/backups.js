const express = require('express');
const router = express.Router();
const path = require('path');
const { protect, requirePlatformOwner } = require('../middleware/auth');
const { createBackup, listBackups, BACKUP_DIR, BACKUP_FILE_RE } = require('../services/backupService');

// SECURITY: a full backup dumps EVERY tenant's clients/deals/tasks/expenses
// into one file — this must never be reachable by an ordinary company
// admin (requireRole('admin') would only ever mean "admin of their own
// tenant"), only by the platform owner who operates the whole database.
router.use(protect);
router.use(requirePlatformOwner);

// GET /api/settings/backups
router.get('/', (req, res) => {
  const backups = listBackups();
  res.json({ backups });
});

// POST /api/settings/backups/create
router.post('/create', async (req, res) => {
  const result = await createBackup();
  if (result.success) {
    res.json({ message: 'Zahira nusxa muvaffaqiyatli yaratildi', result });
  } else {
    res.status(500).json({ error: result.error });
  }
});

// GET /api/settings/backups/download/:filename
router.get('/download/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  if (!BACKUP_FILE_RE.test(filename)) return res.status(400).json({ error: 'Fayl nomi xato' });
  const filepath = path.join(BACKUP_DIR, filename);
  const { logAudit } = require('../middleware/auditLog');
  logAudit('BACKUP_DOWNLOADED', filename, req.userId, req.user.email, req.ip);

  if (!filepath.startsWith(BACKUP_DIR)) {
    return res.status(400).json({ error: 'Fayl yo\'li xato' });
  }

  if (require('fs').existsSync(filepath)) {
    res.download(filepath);
  } else {
    res.status(404).json({ error: 'Zahira fayli topilmadi' });
  }
});

module.exports = router;
