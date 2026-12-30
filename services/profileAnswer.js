const { Op } = require('sequelize');
const { QuizQuestion, QuizOption, QuizAnswer } = require('../models/index');

const asArray = value => Array.isArray(value) ? value : [value];

// The legacy create endpoint accepts a scalar multi-select and omits answer
// on single choices. Updates explicitly clear it. Batch errors are per item.
async function saveProfileAnswer(user_id, { question_id, option_id, answer }, mode) {
    const batch = mode === 'batch';
    const create = mode === 'create';
    const fail = message => ({ success: false, message });
    if (!question_id || (!batch && !user_id)) {
        return fail(batch ? 'question_id is required' : 'user_id and question_id are required');
    }
    const question = await QuizQuestion.findByPk(question_id);
    if (!question) return fail(create ? 'Question with the provided ID does not exist' : 'Question not found');

    const where = { user_id, question_id };
    const values = { ...where, option_id: null, answer: null };
    switch (question.type) {
        case 'single_choice':
            if (!option_id) return fail(batch ? 'option_id is required' : 'option_id is required for single_choice questions');
            if (!await QuizOption.findOne({ where: { id: option_id, question_id } })) {
                return fail(batch ? 'Invalid option_id' : 'Invalid option_id for this question');
            }
            values.option_id = option_id;
            if (create) delete values.answer;
            break;
        case 'multiple_choice': {
            if (create && !option_id) return fail('option_id is required for multiple_choice questions');
            if (!create && !Array.isArray(option_id)) {
                return fail(batch ? 'option_id must be an array' : 'option_id must be an array for multiple_choice questions');
            }
            const ids = asArray(option_id);
            const options = await QuizOption.findAll({ where: { id: { [Op.in]: ids }, question_id } });
            if (options.length !== ids.length) {
                return fail(batch ? 'One or more invalid option_ids' : 'One or more invalid option_ids for this question');
            }
            await QuizAnswer.destroy({ where });
            const data = await Promise.all(ids.map(id => QuizAnswer.create({ ...values, option_id: id })));
            const message = batch ? 'Multiple choice answers updated'
                : create ? 'Multiple choice answers created successfully' : 'Multiple choice answers updated successfully';
            return { success: true, message, data, created: create };
        }
        case 'text':
            if (!answer) return fail(batch ? 'answer is required for text question' : 'answer is required for text questions');
            values.answer = asArray(answer);
            break;
        case 'rating':
            if (!batch && answer == null) {
                return fail(create ? 'answer (rating value) is required for rating questions' : 'answer (rating value) is required');
            }
            if (typeof answer !== 'number' || answer < 50000 || answer > 750000) {
                return fail('Rating must be a number between 50000 and 750000');
            }
            values.answer = [answer];
            break;
        default:
            return fail('Invalid question type');
    }
    const existing = await QuizAnswer.findOne({ where });
    const data = existing ? await existing.update(values) : await QuizAnswer.create(values);
    const created = create && !existing;
    const message = batch ? 'Answer saved' : created ? 'Quiz answer created successfully' : 'Quiz answer updated successfully';
    return { success: true, message, data, created };
}

module.exports = { saveProfileAnswer };
