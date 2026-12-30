const NotificationSettings = require('../../models/notification');

const userSettings = require('../../services/userSettings');
const defaults = {
    documentAnalysisComplete: true,
    chatSummaryFollowUps: true,
    newAiInsightsAvailable: true,
    propertyAlerts: true,
    extensionSaveConfirmations: false,
    tipsAndProductUpdates: false
};
const store = userSettings(NotificationSettings, defaults);

class NotificationSettingsController {
    // Get notification settings for a user
    static async getSettings(req, res) {
        try {
            // Check if user is authenticated
            if (!req.user || !req.user.id) {
                return res.status(401).json({
                    success: false,
                    message: 'User not authenticated'
                });
            }

            const user_id = req.user.id;
            
            const settings = await store.read(user_id);

            res.status(200).json({
                success: true,
                data: settings
            });
        } catch (error) {
            console.error('Error fetching notification settings:', error);
            res.status(500).json({
                success: false,
                message: 'Error fetching notification settings',
                error: error.message
            });
        }
    }

    // Update notification settings for a user
    static async updateSettings(req, res) {
        try {
            // Check if user is authenticated
            if (!req.user || !req.user.id) {
                return res.status(401).json({
                    success: false,
                    message: 'User not authenticated'
                });
            }

            const user_id = req.user.id;
            const updateData = req.body;

            // FIXED: Validate update data
            const validSettings = Object.keys(defaults);

            // Filter out invalid settings
            const filteredUpdateData = {};
            for (const [key, value] of Object.entries(updateData)) {
                if (validSettings.includes(key)) {
                    if (typeof value === 'boolean') {
                        filteredUpdateData[key] = value;
                    } else {
                        return res.status(400).json({
                            success: false,
                            message: `Invalid value for ${key}. Must be boolean.`
                        });
                    }
                }
            }

            if (Object.keys(filteredUpdateData).length === 0) {
                return res.status(400).json({
                    success: false,
                    message: 'No valid settings provided for update'
                });
            }

            const { created, data } = await store.save(user_id, filteredUpdateData);
            return res.status(created ? 201 : 200).json({
                success: true,
                message: created ? 'Notification settings created' : 'Notification settings updated successfully',
                data
            });
        } catch (error) {
            console.error('Error updating notification settings:', error);
            res.status(500).json({
                success: false,
                message: 'Error updating notification settings',
                error: error.message
            });
        }
    }

    // Update specific notification setting
    static async updateSpecificSetting(req, res) {
        try {
            // Check if user is authenticated
            if (!req.user || !req.user.id) {
                return res.status(401).json({
                    success: false,
                    message: 'User not authenticated'
                });
            }

            const user_id = req.user.id;
            const { setting_name } = req.params;
            const { value } = req.body;

            // Validate setting name
            const validSettings = Object.keys(defaults);

            if (!validSettings.includes(setting_name)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid setting name',
                    validSettings
                });
            }

            // Validate value is boolean
            if (typeof value !== 'boolean') {
                return res.status(400).json({
                    success: false,
                    message: 'Setting value must be boolean'
                });
            }

            const { created, data } = await store.save(user_id, { [setting_name]: value });
            return res.status(created ? 201 : 200).json({
                success: true,
                message: created ? 'Notification settings created with updated setting' : `${setting_name} updated successfully`,
                data
            });
        } catch (error) {
            console.error('Error updating notification setting:', error);
            res.status(500).json({
                success: false,
                message: 'Error updating notification setting',
                error: error.message
            });
        }
    }

    // Reset settings to default for a user
    static async resetSettings(req, res) {
        try {
            // Check if user is authenticated
            if (!req.user || !req.user.id) {
                return res.status(401).json({
                    success: false,
                    message: 'User not authenticated'
                });
            }

            const user_id = req.user.id;

            const { created, data } = await store.save(user_id);
            return res.status(created ? 201 : 200).json({
                success: true,
                message: created ? 'Default notification settings created' : 'Notification settings reset to defaults',
                data
            });
        } catch (error) {
            console.error('Error resetting notification settings:', error);
            res.status(500).json({
                success: false,
                message: 'Error resetting notification settings',
                error: error.message
            });
        }
    }

    // Delete notification settings for a user
    static async deleteSettings(req, res) {
        try {
            // Check if user is authenticated
            if (!req.user || !req.user.id) {
                return res.status(401).json({
                    success: false,
                    message: 'User not authenticated'
                });
            }

            const user_id = req.user.id;

            const deletedRowsCount = await NotificationSettings.destroy({
                where: { user_id }
            });

            if (deletedRowsCount === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'No notification settings found for this user'
                });
            }

            res.status(200).json({
                success: true,
                message: 'Notification settings deleted successfully'
            });
        } catch (error) {
            console.error('Error deleting notification settings:', error);
            res.status(500).json({
                success: false,
                message: 'Error deleting notification settings',
                error: error.message
            });
        }
    }
}

module.exports = NotificationSettingsController;