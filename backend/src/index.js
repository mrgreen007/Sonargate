const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const path = require('path');
const { initDatabase } = require('./models/schema');
const authRoutes = require('./routes/authRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const ingestionRoutes = require('./routes/ingestionRoutes');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(cookieParser());
app.use(cors({
  origin: process.env.NODE_ENV === 'development' ? 'http://localhost:5173' : undefined,
  credentials: true
}));

// Initialize Local SQLite Database Schemas
console.log('[Init] Bootstrapping Database...');
initDatabase();
console.log('[Init] Database ready.');

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/ingest', ingestionRoutes);

// If in production, statically serve the built Vite frontend
if (process.env.NODE_ENV === 'production') {
  console.log('[Init] Production mode detected. Serving static frontend assets.');
  const distPath = path.join(__dirname, '../../frontend/dist');
  app.use(express.static(distPath));

  // Catch-all route to hand over routing to React Router
  app.get('*', (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
} else {
  console.log('[Init] Development mode detected. Run Vite server on :5173 separately.');
}

// Start Server
app.listen(PORT, () => {
  console.log(`Sonargate Backend listening on port ${PORT}`);
});
