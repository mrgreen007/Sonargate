const settingsModel = require('../models/settingsModel');

const settingsController = {
  getSettings: (req, res) => {
    try {
      const settings = settingsModel.getAllSettings();
      res.json(settings);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to fetch settings' });
    }
  },

  updateSettings: (req, res) => {
    try {
      const updates = req.body; // Expecting { key1: val1, key2: val2 }
      
      const allowedKeys = ['output_template', 'missing_tag_action', 'validation_mode'];
      
      for (const [key, value] of Object.entries(updates)) {
        if (allowedKeys.includes(key)) {
          settingsModel.updateSetting(key, value);
        }
      }

      res.json({ message: 'Settings updated successfully', settings: settingsModel.getAllSettings() });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to update settings' });
    }
  }
};

module.exports = settingsController;
