const {QuizQuestion,QuizOption,QuizAnswer,User} = require('../../models/index');

const { saveProfileAnswer } = require('../../services/profileAnswer');

async function saveOne(req, res, mode) {
    try {
        const { created, ...result } = await saveProfileAnswer(req.user.id, req.body, mode);
        return res.status(result.success ? (created ? 201 : 200) : 400).json(result);
    } catch (error) {
        console.error('Error saving profile answer');
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
}

class QuizAnswerController {
    async createAnswer(req, res) {
        return saveOne(req, res, 'create');
    }

    // Get all quiz answers
    async getAllAnswers(req, res) {
        try {
            const answers = await QuizAnswer.findAll({
                order: [['id', 'ASC']]
            });

            res.status(200).json({
                success: true,
                message: 'Quiz answers retrieved successfully',
                data: answers,
                count: answers.length
            });
        } catch (error) {
            console.error('Error fetching quiz answers');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }

    // Get quiz answer by ID
    async getAnswerById(req, res) {
        try {
            const { id } = req.params;

            const answer = await QuizAnswer.findByPk(id);

            if (!answer) {
                return res.status(404).json({
                    success: false,
                    message: 'Quiz answer not found'
                });
            }

            res.status(200).json({
                success: true,
                message: 'Quiz answer retrieved successfully',
                data: answer
            });
        } catch (error) {
            console.error('Error fetching quiz answer');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }

    // Get answers by user ID
    async getAnswersByUserId(req, res) {
        try {
            const { user_id } = req.params;
    
            const answers = await QuizAnswer.findAll({
                where: { user_id },
                include: [
                    {
                        model: QuizQuestion,
                        attributes: ['id', 'question_text', 'type']
                    },
                    {
                        model: QuizOption,
                        attributes: ['id', 'option', 'image']
                    }
                ],
                order: [['question_id', 'ASC']]
            });
    
            const formattedAnswers = answers.map(answer => ({
                answer_id: answer.id,
                question: {
                    id: answer.quiz_question.id,
                    text: answer.quiz_question.question_text,
                    type: answer.quiz_question.type
                },
                selected_option: answer.quiz_option ? {
                    id: answer.quiz_option.id,
                    text: answer.quiz_option.option,
                    image: answer.quiz_option.image
                } : null,
                raw_answer: answer.answer || null
            }));
    
            res.status(200).json({
                success: true,
                message: 'User quiz answers with questions retrieved successfully',
                count: formattedAnswers.length,
                data: formattedAnswers
            });
    
        } catch (error) {
            console.error('Error fetching user quiz answers');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }
    
    async getAnswersWithQuestionsByUserId(req, res) {
    try {
        const { user_id } = req.params;

        const answers = await QuizAnswer.findAll({
            where: { user_id },
            order: [['question_id', 'ASC']],
            include: [
                {
                    model: QuizQuestion,
                    attributes: ['id', 'question', 'image'] // Add more fields as needed
                },
                {
                    model: QuizOption,
                    attributes: ['id', 'option', 'image']
                }
            ]
        });

        res.status(200).json({
            success: true,
            message: 'User answers with questions retrieved successfully',
            data: answers,
            count: answers.length
        });
    } catch (error) {
        console.error('Error fetching user answers with questions');
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
}


    // Get answers by question ID
    async getAnswersByQuestionId(req, res) {
        try {
            const { question_id } = req.params;

            const answers = await QuizAnswer.findAll({
                where: { question_id },
                order: [['user_id', 'ASC']]
            });

            res.status(200).json({
                success: true,
                message: 'Question answers retrieved successfully',
                data: answers,
                count: answers.length
            });
        } catch (error) {
            console.error('Error fetching question answers');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }

    // Get specific user's answer for a specific question
    async getUserQuestionAnswer(req, res) {
        try {
            const { user_id, question_id } = req.params;

            const answer = await QuizAnswer.findOne({
                where: { user_id, question_id }
            });

            if (!answer) {
                return res.status(404).json({
                    success: false,
                    message: 'Answer not found for this user and question'
                });
            }

            res.status(200).json({
                success: true,
                message: 'User question answer retrieved successfully',
                data: answer
            });
        } catch (error) {
            console.error('Error fetching user question answer');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }

    // Update quiz answer by question_id and user_id
    async updateAnswer(req, res) {
        return saveOne(req, res, 'update');
    }

    async updateAllAnswers(req, res) {
        try {
            const { answers } = req.body;
            if (!Array.isArray(answers) || !answers.length) {
                return res.status(400).json({ success: false, message: 'answers must be a non-empty array' });
            }
            const results = [];
            for (const item of answers) {
                const { created, ...result } = await saveProfileAnswer(req.user.id, item, 'batch');
                results.push({ question_id: item.question_id, ...result });
            }
            return res.status(200).json({ success: true, message: 'Answers processed', results });
        } catch (error) {
            console.error('Error bulk updating answers');
            return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
        }
    }

    // Delete quiz answer
    async deleteAnswer(req, res) {
        try {
            const { id } = req.params;

            const answer = await QuizAnswer.findByPk(id);

            if (!answer) {
                return res.status(404).json({
                    success: false,
                    message: 'Quiz answer not found'
                });
            }

            await answer.destroy();

            res.status(200).json({
                success: true,
                message: 'Quiz answer deleted successfully'
            });
        } catch (error) {
            console.error('Error deleting quiz answer');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }

    // Delete all answers for a user
    async deleteUserAnswers(req, res) {
        try {
            const { user_id } = req.params;

            const deletedCount = await QuizAnswer.destroy({
                where: { user_id }
            });

            res.status(200).json({
                success: true,
                message: `${deletedCount} quiz answers deleted successfully`,
                deletedCount
            });
        } catch (error) {
            console.error('Error deleting user answers');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }

    // Get quiz completion status for a user
    async getQuizCompletion(req, res) {
        try {
            const { user_id } = req.params;

            // Get total questions count
            const totalQuestions = await QuizQuestion.count();

            // Get answered questions count for user
            const answeredQuestions = await QuizAnswer.count({
                where: { user_id }
            });

            const completionPercentage = totalQuestions > 0 
                ? Math.round((answeredQuestions / totalQuestions) * 100) 
                : 0;

            res.status(200).json({
                success: true,
                message: 'Quiz completion status retrieved successfully',
                data: {
                    user_id: parseInt(user_id),
                    total_questions: totalQuestions,
                    answered_questions: answeredQuestions,
                    completion_percentage: completionPercentage,
                    is_complete: answeredQuestions >= totalQuestions
                }
            });
        } catch (error) {
            console.error('Error fetching quiz completion');
            res.status(500).json({
                success: false,
                message: 'Internal server error',
                error: error.message
            });
        }
    }
}

module.exports = new QuizAnswerController();