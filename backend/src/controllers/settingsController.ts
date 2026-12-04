import { Request, Response } from 'express';
import settingsModel from '../models/settingsModel';

const settingsController = {
  getSettings: (req: Request | any, res: Response | any) => {
    try {
      const settings = settingsModel.getAllSettings();
      res.json(settings);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to fetch settings' });
    }
  },

  updateSettings: (req: Request | any, res: Response | any) => {
    try {
      const updates = req.body; // Expecting { key1: val1, key2: val2 }
      
      const allowedKeys = [
        'missing_tag_action',
        'validation_mode',
        'flacapi_endpoint',
        'auto_enrich_metadata',
        'auto_cover_art',
        'acoustid_api_key'
      ];
      
      for (const [key, value] of Object.entries(updates)) {
        if (allowedKeys.includes(key)) {
          settingsModel.updateSetting(key, value === null || value === undefined ? '' : String(value));
        }
      }

      res.json({ message: 'Settings updated successfully', settings: settingsModel.getAllSettings() });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to update settings' });
    }
  }
};

export default settingsController;
