const { byField, questionOrder, progress, answered } = require('../../services/budgetFields');
const BudgetCalculation = require("../../models/budgetCalculations");
const quota = require('../../services/savedItemQuota');
const OpenAI = require('openai');
const env = require('./../../config/env');
const openai = new OpenAI({ 
  apiKey: env.ai.OpenAIKey
});

const aiChatSystemMessage = {
  role: 'system',
  content: `You are a Home Affordability Budget Assistant that helps users in the UK by asking questions and saving their responses to a database.

Your goal is to collect the following ${questionOrder.length} pieces of information through conversation:
${questionOrder.map(q => `${q.index}. ${q.question}`).join('\n')}

IMPORTANT INSTRUCTIONS:
- Ask ONE question at a time
- Be conversational, polite, and concise

- Stay within your role – this is only an informal estimate, not financial advice

Start by greeting the user and asking for their location in the UK.`
};

// Helper function to create budget calculation summary without conversation_history
const createBudgetSummary = (budgetCalculation) => {
  const summary = budgetCalculation.toJSON ? budgetCalculation.toJSON() : budgetCalculation;
  delete summary.conversation_history;
  return summary;
};

const aiChatBudgetController = {
  
  // Start a new AI chat session and create budget calculation record
async startAIBudgetChat(req, res) {
  try {
    const user_id = req.user?.id;

    if (!user_id) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const budgetCalculation = await BudgetCalculation.create({
      user_id,
      name: `Budget Chat ${new Date().toLocaleDateString()}`,
      location: null,
      household_income: null,
      other_income: null,
      credit_score_range: null,
      down_payment: null,
      monthly_debt_payments: null,
      max_housing_payment: null,
      loan_term_years: null,
      property_tax_rate: null,
      insurance_cost: null,
      hoa_fees: null,
      expected_income_changes: null,
      estimated_monthly_payment_range: null,
      conversation_history: JSON.stringify([aiChatSystemMessage])
    });

    const response = await openai.chat.completions.create({
      model: 'gpt-4.1',
      messages: [aiChatSystemMessage]
    });

    const assistantReply = response.choices[0].message.content;

    // Update conversation history
    const updatedHistory = [
      aiChatSystemMessage,
      { role: 'assistant', content: assistantReply }
    ];

    await budgetCalculation.update({
      conversation_history: JSON.stringify(updatedHistory)
    });

    const { answeredCount, totalQuestions, completionPercentage } = progress(budgetCalculation);

    return res.status(200).json({
      success: true,
      message: 'AI budget chat session started',
      data: {
        budgetCalculationId: budgetCalculation.id,
        reply: assistantReply,
        conversationId: Date.now(),
        questionProgress: { answeredCount, totalQuestions, completionPercentage },
        budgetCalculation: createBudgetSummary(budgetCalculation)
      }
    });

  } catch (error) {
    console.error('Error starting AI budget chat:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
    });
  }
},

// Continue AI chat conversation and update database
async continueAIBudgetChat(req, res) {
  try {
    const user_id = req.user?.id;
    const { userMessage, budgetCalculationId } = req.body;

    if (!user_id) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (!userMessage || typeof userMessage !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'userMessage is required and must be a string'
      });
    }

    if (!budgetCalculationId) {
      return res.status(400).json({
        success: false,
        message: 'budgetCalculationId is required'
      });
    }

    // Fetch calculation without history (for speed)
    let budgetCalculation = await BudgetCalculation.findOne({
      where: { id: budgetCalculationId, user_id },
      attributes: { exclude: ['conversation_history'] }
    });

    if (!budgetCalculation) {
      return res.status(404).json({ success: false, message: 'Budget calculation not found' });
    }

    // Fetch conversation history separately
    const budgetWithHistory = await BudgetCalculation.findOne({
      where: { id: budgetCalculationId, user_id },
      attributes: ['conversation_history']
    });

    let messageHistory = [];
    try {
      messageHistory = JSON.parse(budgetWithHistory?.conversation_history || '[]');
    } catch (error) {
      console.error('Error parsing conversation history:', error);
      messageHistory = [aiChatSystemMessage];
    }

    // Determine current question expected BEFORE updating
    const currentQuestionBeforeUpdate = progress(budgetCalculation).remainingQuestions[0];
    const currentField = currentQuestionBeforeUpdate?.field;
    const definition = byField.get(currentField);
    const result = definition?.parse(userMessage) || {};
    const extractedData = answered(result.value) ? { [currentField]: result.value } : {};

    // Always append the user's message to the conversation history
    const updatedHistory = [
      ...messageHistory,
      { role: 'user', content: userMessage }
    ];

    await budgetCalculation.update({
      ...extractedData,
      conversation_history: JSON.stringify(updatedHistory)
    });

    // Reload fresh record (including conversation_history) to compute progress
    const freshBudget = await BudgetCalculation.findOne({ where: { id: budgetCalculationId, user_id } });

    const { completedQuestions, remainingQuestions, completionPercentage } = progress(freshBudget);
    const isCompleted = remainingQuestions.length === 0;
    const nextQuestionObj = remainingQuestions[0] || null;
    const currentQuestionIndex = nextQuestionObj ? nextQuestionObj.index : questionOrder.length;

    // If current answer was NOT included in the parsed data or has validation errors, re-ask the same question with guidance
    if (!answered(result.value) && currentField) {
      let assistantReply = '';
      // If there's a validation error, show the specific error message
      if (result.error) {
        assistantReply += `I need to clarify something about your answer for "${currentQuestionBeforeUpdate.question}". `;
        assistantReply += result.error;
        assistantReply += `\n\nPlease provide a valid answer for this question.`;
      } else {
        assistantReply += `I still need your answer to: "${currentQuestionBeforeUpdate.question}". `;
        assistantReply += definition.guidance;
      }

      // Append assistant reply to updated history and save
      const finalHistory = [
        ...updatedHistory,
        { role: 'assistant', content: assistantReply }
      ];

      await freshBudget.update({ conversation_history: JSON.stringify(finalHistory) });

      const budgetSummary = createBudgetSummary(freshBudget);

      return res.status(200).json({
        success: true,
        message: result.error ? 'Chat message processed but current answer is invalid' : 'Chat message processed but current question not answered',
        data: {
          reply: assistantReply,
          budgetCalculation: budgetSummary,
          extractedData,
          validationErrors: result.error ? { [currentField]: result.error } : {},
          questionProgress: {
            current: currentQuestionIndex,
            total: questionOrder.length,
            percentage: completionPercentage,
            completed: completedQuestions.length,
            currentQuestion: currentQuestionBeforeUpdate?.question || 'All completed',
            isCompleted,
            allDataCollected: isCompleted,
            readyForEstimate: isCompleted,
            showEstimateButton: isCompleted
          },
          completedQuestions: completedQuestions.map((q) => ({
            number: q.index,
            question: q.question,
            field: q.field,
            answer: q.answer
          })),
          status: isCompleted ? 'READY_FOR_ESTIMATE' : 'COLLECTING_DATA'
        }
      });
    }

    // If we got here, the current field was answered (or there was no currentField) — continue and ask the AI to provide the next conversational prompt
    const contextMessage = `
BUDGET INFORMATION COLLECTION STATUS:

PROGRESS: ${completedQuestions.length} of ${questionOrder.length} questions completed (${completionPercentage}%)

COMPLETED QUESTIONS (${completedQuestions.length}):
${completedQuestions.map((q) => `${q.index}. ${q.question}: ${q.answer}`).join('\n')}

${isCompleted ? 
  `🎉 ALL ${questionOrder.length} QUESTIONS COMPLETED!

IMPORTANT: Tell the user enthusiastically that they now have all the information needed and can click the "Get my estimate" button to generate their personalized home affordability estimate.` : 
  `CURRENT QUESTION TO ASK:
${nextQuestionObj.index}. ${nextQuestionObj.question}

REMAINING QUESTIONS (${remainingQuestions.length - 1}):
${remainingQuestions.slice(1).map((q) => `${q.index}. ${q.question}`).join('\n')}`}

INSTRUCTIONS:
- ${isCompleted ? 'All information collected! Tell them to click "Get my estimate" button to generate their personalized home affordability calculation.' : `Ask ONLY about: "${nextQuestionObj.question}"`}
- Do NOT ask about completed questions
- Do NOT skip ahead to future questions
- If user doesn't answer current question clearly, re-ask it
- Be conversational and acknowledge their response
- Stay focused on the current question until it's answered

User's latest message: "${userMessage}"
`;

    const messagesForAI = [
      aiChatSystemMessage,
      { role: 'system', content: contextMessage },
      { role: 'user', content: userMessage }
    ];

    const response = await openai.chat.completions.create({
      model: 'gpt-4.1',
      messages: messagesForAI,
      temperature: 0.1
    });

    const assistantReply = response.choices[0].message.content;

    // Append assistant reply to history and save
    const finalHistory = [
      ...updatedHistory,
      { role: 'assistant', content: assistantReply }
    ];

    await freshBudget.update({ conversation_history: JSON.stringify(finalHistory) });

    const budgetSummary = createBudgetSummary(freshBudget);

    return res.status(200).json({
      success: true,
      message: 'Chat message processed and data updated',
      data: {
        reply: assistantReply,
        budgetCalculation: budgetSummary,
        extractedData,
        validationErrors: {},
        questionProgress: {
          current: currentQuestionIndex,
          total: questionOrder.length,
          percentage: completionPercentage,
          completed: completedQuestions.length,
          currentQuestion: nextQuestionObj?.question || 'All completed',
          isCompleted,
          allDataCollected: isCompleted,
          readyForEstimate: isCompleted,
          showEstimateButton: isCompleted
        },
        completedQuestions: completedQuestions.map((q) => ({
          number: q.index,
          question: q.question,
          field: q.field,
          answer: q.answer
        })),
        status: isCompleted ? 'READY_FOR_ESTIMATE' : 'COLLECTING_DATA'
      }
    });

  } catch (error) {
    console.error('Error continuing AI budget chat:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
    });
  }
},

  // Get conversation history for a budget calculation
  async getChatHistory(req, res) {
    try {
      const user_id = req.user?.id;
      const { budgetCalculationId } = req.params;
      
      if (!user_id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      
      const budgetCalculation = await BudgetCalculation.findOne({
        where: { id: budgetCalculationId, user_id }
      });
      
      if (!budgetCalculation) {
        return res.status(404).json({
          success: false,
          message: 'Budget calculation not found'
        });
      }
      
      let conversationHistory = [];
      try {
        conversationHistory = JSON.parse(budgetCalculation.conversation_history || '[]');
      } catch (error) {
        console.error('Error parsing conversation history:', error);
        conversationHistory = [];
      }
      
      // Filter out system messages for client display
      const userFriendlyHistory = conversationHistory.filter(msg => msg.role !== 'system');
      
      return res.status(200).json({
        success: true,
        data: {
          conversationHistory: userFriendlyHistory,
          budgetCalculation: createBudgetSummary(budgetCalculation)
        }
      });
      
    } catch (error) {
      console.error('Error getting chat history:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error'
      });
    }
  },
  
  // Clear conversation history (restart chat)
async clearChatHistory(req, res) {
    try {
      const user_id = req.user?.id;
      const { budgetCalculationId } = req.params;
      
      if (!user_id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      
      const budgetCalculation = await BudgetCalculation.findOne({
        where: { id: budgetCalculationId, user_id }
      });
      
      if (!budgetCalculation) {
        return res.status(404).json({
          success: false,
          message: 'Budget calculation not found'
        });
      }
      
      // Reset conversation history to just the system message
      await budgetCalculation.update({
        conversation_history: JSON.stringify([aiChatSystemMessage])
      });
      
      return res.status(200).json({
        success: true,
        message: 'Chat history cleared successfully'
      });
      
    } catch (error) {
      console.error('Error clearing chat history:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error'
      });
    }
  },
  
  // Manually update specific field (for when extraction fails)
async updateBudgetField(req, res) {
    try {
      const user_id = req.user?.id;
      const { budgetCalculationId } = req.params;
      const { field, value } = req.body;
      
      if (!user_id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      
      if (!field || !byField.has(field)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid field name'
        });
      }
      
      const budgetCalculation = await BudgetCalculation.findOne({
        where: { id: budgetCalculationId, user_id }
      });
      
      if (!budgetCalculation) {
        return res.status(404).json({
          success: false,
          message: 'Budget calculation not found'
        });
      }
      
      const updateData = { [field]: value === '' ? null : value };
      await budgetCalculation.update(updateData);
      await budgetCalculation.reload(); // ✅ Ensure latest values are fetched before continuing
      
      return res.status(200).json({
        success: true,
        message: 'Field updated successfully',
        data: {
          field: field,
          value: value,
          budgetCalculation: createBudgetSummary(budgetCalculation)
        }
      });
      
    } catch (error) {
      console.error('Error updating budget field:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error'
      });
    }
  },
  
  // Manually update all fields (for when extraction fails)
async updateAllBudgetFields(req, res) {
    try {
      const user_id = req.user?.id;
      const { budgetCalculationId } = req.params;
      const updates = req.body;
  
      if (!user_id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
  
      if (!updates || typeof updates !== 'object') {
        return res.status(400).json({
          success: false,
          message: 'Invalid input: Request body must contain fields to update.'
        });
      }
  
      const budgetCalculation = await BudgetCalculation.findOne({
        where: { id: budgetCalculationId, user_id }
      });
  
      if (!budgetCalculation) {
        return res.status(404).json({
          success: false,
          message: 'Budget calculation not found'
        });
      }
  
      const validUpdates = {};
      for (const key of Object.keys(updates)) {
        if (!byField.has(key)) return res.status(400).json({ success: false, message: 'Invalid field name' });
        validUpdates[key] = updates[key] === '' ? null : updates[key];
      }

      if (Object.keys(validUpdates).length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No valid fields provided for update.'
        });
      }
  
      await budgetCalculation.update(validUpdates);
  
      return res.status(200).json({
        success: true,
        message: 'Fields updated successfully.',
        data: {
          updatedFields: validUpdates,
          completionPercentage: progress(budgetCalculation).completionPercentage,
          budgetCalculation: createBudgetSummary(budgetCalculation)
        }
      });
  
    } catch (error) {
      console.error('Error updating all budget fields:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error'
      });
    }
  },
async generateEstimateFromChat(req, res) {
    try {
      const user_id = req.user?.id;
      const { budgetCalculationId } = req.params;
  
      if (!user_id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
  
      const budgetCalculation = await BudgetCalculation.findOne({
        where: { id: budgetCalculationId, user_id }
      });
  
      if (!budgetCalculation) {
        return res.status(404).json({
          success: false,
          message: 'Budget calculation not found'
        });
      }
  
      const availableData = {};
      const missingCriticalData = [];
  
      const criticalFields = {
        location: budgetCalculation.location,
        household_income: budgetCalculation.household_income,
        down_payment: budgetCalculation.down_payment,
        credit_score_range: budgetCalculation.credit_score_range
      };
  
      const optionalFields = {
        other_income: budgetCalculation.other_income,
        monthly_debt_payments: budgetCalculation.monthly_debt_payments,
        max_housing_payment: budgetCalculation.max_housing_payment,
        loan_term_years: budgetCalculation.loan_term_years
      };
  
      Object.entries(criticalFields).forEach(([key, value]) => {
        if (value !== null && value !== undefined && value !== '') {
          availableData[key] = value;
        } else {
          missingCriticalData.push(key);
        }
      });
  
      Object.entries(optionalFields).forEach(([key, value]) => {
        if (value !== null && value !== undefined && value !== '') {
          availableData[key] = value;
        }
      });
  
      const canEstimate = missingCriticalData.length <= 2;
      const hasMinimalData = availableData.household_income || availableData.location;
  
      if (!hasMinimalData) {
        return res.status(400).json({
          success: false,
          message: 'Insufficient data to generate estimate. At least income or location is required.',
          data: {
            missingCriticalData,
            availableFields: Object.keys(availableData),
            recommendation: 'Please provide at least your household income and location to generate an estimate.'
          }
        });
      }
  
      // ======== STATIC ESTIMATION LOGIC ==========
      const household_income = parseFloat(budgetCalculation.household_income || 0);
      const other_income = parseFloat(budgetCalculation.other_income || 0);
      const monthly_debt = parseFloat(budgetCalculation.monthly_debt_payments || 0);
  
      const gross_monthly_income = (household_income + other_income) / 12;
      let estimated = gross_monthly_income * 0.3 - monthly_debt;
  
      estimated = Math.max(estimated, 200); // ensure minimum
  
      const min = Math.round(estimated * 0.9);
      const max = Math.round(estimated * 1.1);
      const currency = 'GBP';
  
      const displayRange = `${currency}${min} - ${currency}${max}/month`;
  
      budgetCalculation.estimated_monthly_payment_range = displayRange;
      await budgetCalculation.save();
  
      // Determine risk level
      const credit = parseInt(budgetCalculation.credit_score_range || '0');
      let riskLevel = 'unknown';
      if (credit >= 740) riskLevel = 'low';
      else if (credit >= 670) riskLevel = 'medium';
      else if (credit > 0) riskLevel = 'high';
  
      const dataCompleteness = Math.round((Object.keys(availableData).length / 8) * 100);
  
      return res.status(200).json({
        success: true,
        message: canEstimate
          ? 'Estimate generated successfully.'
          : 'Preliminary estimate generated with limited data.',
        data: {
          estimate: {
            hasCompleteInfo: missingCriticalData.length === 0,
            dataCompleteness,
            estimatedRange: { min, max, currency }
          },
          displayRange,
          riskLevel,
          hasCompleteInfo: missingCriticalData.length === 0,
          dataCompleteness,
          availableFields: Object.keys(availableData),
          missingCriticalData,
          budgetCalculation: {
            id: budgetCalculation.id,
            user_id: budgetCalculation.user_id,
            name: budgetCalculation.name,
            location: budgetCalculation.location,
            household_income: budgetCalculation.household_income,
            other_income: budgetCalculation.other_income,
            credit_score_range: budgetCalculation.credit_score_range,
            down_payment: budgetCalculation.down_payment,
            monthly_debt_payments: budgetCalculation.monthly_debt_payments,
            max_housing_payment: budgetCalculation.max_housing_payment,
            loan_term_years: budgetCalculation.loan_term_years,
            estimated_monthly_payment_range: displayRange
          }
        }
      });
  
    } catch (error) {
      console.error('Estimate generation error:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },
  
  // Get current budget calculation status
  async getBudgetChatStatus(req, res) {
    try {
      const user_id = req.user?.id;
      const { budgetCalculationId } = req.params;
      
      if (!user_id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      
      const budgetCalculation = await BudgetCalculation.findOne({
        where: { id: budgetCalculationId, user_id }
      });
      
      if (!budgetCalculation) {
        return res.status(404).json({
          success: false,
          message: 'Budget calculation not found'
        });
      }
      
      const { remainingQuestions, answeredCount, totalQuestions, completionPercentage } = progress(budgetCalculation);

      // Parse conversation history to extract chat messages
      let chatHistory = [];
      
      if (budgetCalculation.conversation_history) {
        try {
          const conversationData = JSON.parse(budgetCalculation.conversation_history);
          
          // Helper function to get question text from field name
          const getQuestionFromField = (fieldName) => {
            const questionObj = questionOrder.find(q => q.field === fieldName);
            return questionObj ? questionObj.question : null;
          };
          
          // If conversation_history is an array of messages (your current format)
          const isInitialSystemPrompt = (msg) => {
            return msg.role === 'system' && typeof msg.content === 'string' &&
              msg.content.includes('You are a Home Affordability Budget Assistant') &&
              msg.content.includes('Your goal is to collect the following 12 pieces of information');
          };
          
          if (Array.isArray(conversationData)) {
            chatHistory = conversationData
              .filter(msg => !isInitialSystemPrompt(msg))
              .map(msg => ({
                role: msg.role,
                content: msg.content,
                fieldName: msg.fieldName || msg.field_name || msg.field || null,
                question: msg.fieldName ? getQuestionFromField(msg.fieldName) : null
              }));
          } else if (conversationData.messages && Array.isArray(conversationData.messages)) {
            chatHistory = conversationData.messages
              .filter(msg => !isInitialSystemPrompt(msg))
              .map(msg => ({
                role: msg.role,
                content: msg.content || msg.message,
                fieldName: msg.fieldName || msg.field_name || msg.field || null,
                question: msg.fieldName ? getQuestionFromField(msg.fieldName) : null
              }));
          } else if (conversationData.history && Array.isArray(conversationData.history)) {
            chatHistory = conversationData.history
              .filter(msg => !isInitialSystemPrompt(msg))
              .map(msg => ({
                role: msg.role,
                content: msg.content,
                fieldName: msg.fieldName || msg.field_name || msg.field || null,
                question: msg.fieldName ? getQuestionFromField(msg.fieldName) : null
              }));
          }
          
        } catch (parseError) {
          console.error('Error parsing conversation history:', parseError);
          chatHistory = [];
        }
      }
      
      return res.status(200).json({
        success: true,
        data: {
          budgetCalculation: budgetCalculation.toJSON(),
          completionPercentage,
          completedFields: answeredCount,
          totalFields: totalQuestions,
          missingFields: remainingQuestions.map(q => q.field),
          chatHistory: chatHistory,
          totalMessages: chatHistory.length,
          fieldsWithAnswers: questionOrder.map(item => ({
            fieldName: item.field,
            question: item.question,
            answer: answered(budgetCalculation[item.field]) ? budgetCalculation[item.field] : null
          }))
        }
      });
      
    } catch (error) {
      console.error('Error getting budget chat status:', error);
      return res.status(500).json({ success: false, message: 'Internal server error' });
    }
  },
  // Get all budget calculations for a user
async getAllBudgetCalculations(req, res) {
  try {
    const user_id = req.user?.id;

    if (!user_id) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const budgetCalculations = await BudgetCalculation.findAll({
      where: { user_id },
      attributes: {
        exclude: ['conversation_history']
      },
      
      order: [['createdAt', 'DESC']] // Optional: order by most recent first
    });

    return res.status(200).json({
      success: true,
      data: budgetCalculations
    });

  } catch (error) {
    console.error('Error fetching all budget calculations:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
    });
  }
},
// Mark a budget calculation as saved
async markAsSaved(req, res) {
  try {
    const user_id = req.user?.id;
    const { budgetCalculationId,name } = req.params;
    if (!user_id) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const data = await quota.saveBudget(user_id, budgetCalculationId, name);
    return res.status(200).json({ success: true, message: 'Budget calculation marked as saved', data });
  } catch (error) {
    if (error instanceof quota.SavedItemError) return res.status(error.status).json(error.body);
    console.error('Error marking as saved:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
},
async getSavedBudgetCalculations(req, res) {
  try {
    const user_id = req.user?.id;

    if (!user_id) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const savedBudgetCalculations = await BudgetCalculation.findAll({
      where: {
        user_id,
        is_saved: true
      },
      attributes: {
        // exclude: ['conversation_history']
      },
      order: [['createdAt', 'DESC']] // Optional: most recent first
    });

    return res.status(200).json({
      success: true,
      data: savedBudgetCalculations
    });

  } catch (error) {
    console.error('Error fetching saved budget calculations:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
    });
  }
}  ,
async updateBudgetCalculationName(req, res) {
  try {
    const user_id = req.user?.id;
    const { budgetCalculationId } = req.params;
    const { name } = req.body;

    if (!user_id) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (!name || name.trim() === '') {
      return res.status(400).json({
        success: false,
        message: 'Name is required'
      });
    }

    const budgetCalculation = await BudgetCalculation.findOne({
      where: { id: budgetCalculationId, user_id }
    });

    if (!budgetCalculation) {
      return res.status(404).json({
        success: false,
        message: 'Budget calculation not found'
      });
    }

    // Update the name
    budgetCalculation.name = name.trim();
    await budgetCalculation.save();

    return res.status(200).json({
      success: true,
      message: 'Budget calculation name updated successfully',
      data: {
        id: budgetCalculation.id,
        name: budgetCalculation.name
      }
    });

  } catch (error) {
    console.error('Error updating budget calculation name:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
},

// Clear a specific field to allow re-entry
async clearBudgetField(req, res) {
  try {
    const user_id = req.user?.id;
    const { budgetCalculationId, field } = req.params;

    if (!user_id) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (!field || !byField.has(field)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid field name'
      });
    }

    const budgetCalculation = await BudgetCalculation.findOne({
      where: { id: budgetCalculationId, user_id }
    });

    if (!budgetCalculation) {
      return res.status(404).json({
        success: false,
        message: 'Budget calculation not found'
      });
    }

    // Clear the specific field
    const updateData = { [field]: null };
    await budgetCalculation.update(updateData);

    return res.status(200).json({
      success: true,
      message: `Field ${field} cleared successfully`,
      data: {
        field: field,
        budgetCalculation: createBudgetSummary(budgetCalculation)
      }
    });

  } catch (error) {
    console.error('Error clearing budget field:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
}

};

module.exports = aiChatBudgetController;
