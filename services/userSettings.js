// Controllers supply validated fields only. A no-op update can report zero
// affected rows, so check for an existing record before creating defaults.
function userSettings(Model, defaults) {
    async function read(user_id, options = {}) {
        const where = { user_id };
        return await Model.findOne({ ...options, where }) || Model.create({ ...defaults, user_id });
    }

    async function save(user_id, changes = defaults) {
        const where = { user_id };
        await Model.update({ ...changes }, { where });
        const existing = await Model.findOne({ where });
        if (existing) return { created: false, data: existing };
        return { created: true, data: await Model.create({ ...defaults, ...changes, user_id }) };
    }

    return { read, save };
}

module.exports = userSettings;
