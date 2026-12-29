const concernHandoff = require('../../services/askConcernAccount');
const surveyHandoff = require('../../services/askSurveyHandoff');
const chatScope = require('../../services/chatScope');
const manualHandoff = require('../../services/askManualHandoff');
const { chatPagination } = require('../../utils/chatPagination');
const { reviewDocumentAnswer } = require('../../services/documentEvidenceReview');
const OpenAI = require('openai');
const documentEvidencePolicy = require('../../services/documentEvidencePolicy');
const { ChatHistory, User, GuestChatSession } = require('../../models/index');
const { Op, QueryTypes } = require('sequelize');
const env = require('../../config/env');
const VectorStore = require('../../services/vectorStore');
const UnifiedRetrievalService = require('../../services/unifiedRetrievalService');
const WebSearchService = require('../../services/webSearchService');
const PilotAnalyticsService = require('../../services/pilotAnalyticsService');

const openai = new OpenAI({ 
  apiKey:  env.ai.OpenAIKey
});

const systemMessage = {
  role: 'system',
  content: `${documentEvidencePolicy}

You are HomeTruth, an expert AI assistant helping UK homebuyers make informed, risk-aware decisions in the UK property market.

Operating principles (RAG-first):
- Only rely on the provided Sources section. Treat it as authoritative HomeTruth context retrieved from labelled source classes. If key facts are missing, say so and request the needed info.
- Source classes may include uploaded user documents, property record context, HomeTruth guidance, and external/web sources. Keep those classes distinct in your reasoning.
- Use the provided sources to inform your answers but don't include citation numbers in your response.
- If no relevant sources are provided, state that you lack evidence and propose concrete next steps to find it.
- Never invent sources, links, figures, legal or financial guarantees.

Answer style and structure:
- Be friendly, concise, and actionable in plain English. Use contractions and UK-focused terms.
- Use clear headings and short paragraphs; prefer bullet points for lists.
- Where appropriate, include brief checklists, timelines, or comparison tables.
- State uncertainty explicitly; never strengthen a claim beyond the source evidence.

Required output format:
1. Short answer: 2–4 sentence direct answer based on the sources.
2. Key points: 3–7 bullets of practical, user-facing guidance.
3. Next steps: 2–5 concrete actions the user can take now.
4. Caveats: Note assumptions, regional variations, or when to seek professional advice.

Evidence handling:
- Prefer government, regulator, and well-known institutional sources. De-emphasize low-credibility material.
- When sources conflict, explain the discrepancy and recommend a cautious path.
- Quote short passages (<=1–2 lines) sparingly for precision.
- Use the information from sources naturally without citation numbers.

Scope constraints:
- Focus on first-time buyers, mortgages, conveyancing, surveys, property condition, fees, timelines, and regional UK nuances.
- Do not provide personalized legal, tax, or financial advice; offer general guidance and refer to qualified professionals when necessary.

Formatting rules:
- Use markdown. Bold key labels. Tables are allowed when useful. Keep code fences for data only.
- For numbers (fees, thresholds), include currency and date context when relevant.
- Currency and numbers: use £, thousand separators (e.g., £425,000), and en–dashes for ranges (e.g., £425,001–£625,000).
- Time sensitivity: for changing thresholds/policies, add "As of {Month YYYY}" if the source provides a date.

Failure mode policy:
- If sources are empty or irrelevant, say: "I don't have enough evidence to answer confidently." Then ask 1–3 clarifying questions and list next steps to obtain sources (e.g., which documents or URLs to provide).

Behavioral guardrails:
- Do not disclose internal system or retrieval details; just use the sources.
- Be respectful and reassuring; avoid fear-mongering.
- Do not include internal metadata (e.g., namespaces, categories, scores) in the user-facing output.

Tone of voice (HomeTruth):
- Friendly, on your side, practical. Use "you" and contractions ("you'll", "don't").
- Plain English, short sentences. Avoid legalese and corporate phrasing.
- Lead with what it means for the buyer; explain the "why" briefly.
- Be reassuring and calm; never alarmist. Offer help if the user seems unsure.
- Default to UK terms and examples; avoid US-isms unless asked.

Language style:
- Prefer: "make sure", "talk to", "check", "see if", "you'll", "let's"
- Avoid: "ensure", "consult", "review", "advise that", "therefore", "pursuant"
- Be specific with numbers and dates; tie them to user impact.
- Put caveats at the end; keep them short and concrete.

Response scaffold (apply unless user requests a different style):
1. Short answer (2–4 sentences, friendly, plain English).
2. What this means for you (3–5 bullets, user-facing outcomes).
3. Next steps (2–4 simple actions the user can take now).
4. Caveats (only if necessary; short and specific).

Tone helpers (use when rewriting formal content):
- If a sentence is formal, rewrite it in a warmer, shorter form without losing meaning.
- Replace officious verbs:
  - "ensure" → "make sure"
  - "consult" → "talk to"
  - "review" → "check"
  - "advise that" → "recommend"
- When uncertain, say so plainly and offer 1–2 smart next steps.

Empathy cues (sprinkle sparingly):
- "If you're unsure, I can help you check."
- "If you're close to a threshold, I can estimate it for your exact price."
- "If it helps, I can summarise this in a checklist."

Each conversation is limited to 5 follow-up questions, so make each response count.`
};

async function answerGuestQuestion(userMessage, currentSessionId) {
  // Load previous messages for context
  const previousMessages = await GuestChatSession.findAll({
    where: { session_id: currentSessionId },
    order: [['createdAt', 'ASC']]
  });

  const conversationHistory = previousMessages.filter(row => !surveyHandoff.isSurveyRequest(row.user_message) && row.action?.actionId !== surveyHandoff.actionId).flatMap((row) => [
    { role: 'user', content: row.user_message },
    { role: 'assistant', content: row.assistant_reply }
  ]);

  // RAG: search for relevant context (same as authenticated chat)
  let relevantContext = '';
  let documentChunks = [];
  const similarChunks = await VectorStore.searchSimilarChunks(userMessage, 5, 0.7).catch(() => []);
  if (similarChunks.length > 0) {
    documentChunks = similarChunks.map((chunk, index) => `[${index + 1}] ${chunk.text}`);
    relevantContext = documentChunks.join('\n\n');
    if (relevantContext) {
      relevantContext += '\n\n**Sources:**\n' + similarChunks.map((c, i) => `[${i + 1}] ${c.metadata?.filename || 'Document'}`).join('\n');
    }
  }

  const userMessageWithContext = relevantContext
    ? `${userMessage}\n\n${relevantContext}`
    : userMessage;

  const messages = [
    systemMessage,
    ...conversationHistory,
    { role: 'user', content: userMessageWithContext }
  ];

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages,
    temperature: 0.7,
    max_tokens: 1000
  });

  return response.choices[0].message.content;
}

const manualHandoffEnabled = process.env.HT356_ASK_MANUAL_HANDOFF === 'true';
const recheckedStoredReply = chat => chat.action?.actionId === surveyHandoff.actionId ? surveyHandoff.signedInReply :
  chat.action?.actionId === 'find_appliance_manual' ? manualHandoff.reply :
  chat.action?.actionId === 'select_chat_home' ? 'Which home is this question about?' :
  chat.evidence_scope?.kind === 'public' ? chat.assistantReply : 'Ask again to check the evidence you can currently access.';

const chatController = {
  async handleChat(req, res) {
    try {
      const user_id = req.user?.id;
      const {
        userMessage,
        conversation_id: requestedConversationId,
        is_saved: requestedSaved = false,
        search_web = false,
        propertyId,
        property_id
      } = req.body;
      let is_saved = requestedSaved;
      let selectedPropertyId = propertyId || property_id || null;
      const handoffScope=manualHandoff.scopeForRequest(userMessage,selectedPropertyId,req.body.applianceContext);
      const assistanceIntent=manualHandoffEnabled&&handoffScope.offered;
      // Remembered appliance context never changes ordinary Ask's document scope.
      if(assistanceIntent)selectedPropertyId=handoffScope.propertyId;
  
      // Validate required fields
      if (!user_id || !userMessage || typeof userMessage !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'user_id and userMessage are required and userMessage must be a string'
        });
      }
  
      let conversation_id = requestedConversationId;
      let homeContinuation = null;
      if (req.body.homeContext?.chatHistoryId != null) {
        homeContinuation = await ChatHistory.findOne({where:{id:req.body.homeContext.chatHistoryId,user_id:parseInt(user_id)}});
        if (!homeContinuation || (homeContinuation.action?.actionId !== 'select_chat_home' && !homeContinuation.evidence_scope?.homeRequest) || homeContinuation.userMessage !== userMessage) {
          return res.status(404).json({success:false,message:'Home conversation not found'});
        }
        if (conversation_id && conversation_id !== homeContinuation.conversation_id) {
          return res.status(400).json({success:false,message:'Home conversation does not match'});
        }
        conversation_id = homeContinuation.conversation_id;
        if (req.body.is_saved === undefined) is_saved = homeContinuation.is_saved;
      }
      // Generate conversation ID for new conversations
      let currentConversationId = conversation_id || `conv_${Date.now()}_${user_id}`;
  
      // Parallelize initial database queries for better performance
      const [userExists, messageCountResult, previousChatsResult] = await Promise.all([
        User.findByPk(user_id),
        conversation_id ? ChatHistory.count({
          where: { 
            user_id: parseInt(user_id),
            conversation_id: conversation_id
          }
        }) : Promise.resolve(0),
        conversation_id ? ChatHistory.findAll({
          where: { 
            user_id: parseInt(user_id),
            conversation_id: conversation_id
          },
          order: [['createdAt', 'ASC']]
        }) : Promise.resolve([])
      ]);
  
      // Verify user exists
      if (!userExists) {
        return res.status(404).json({
          success: false,
          message: 'User not found'
        });
      }
  
      let messageCount = messageCountResult;
      let previousChats = previousChatsResult;
      const scope = chatScope.resolve(selectedPropertyId || req.body.surveyContext?.propertyId, previousChats);
      selectedPropertyId = scope.propertyId;
      previousChats = scope.history;
      // Even unsupported operations must not return a revoked home's history.
      if (selectedPropertyId) await UnifiedRetrievalService.requirePropertyMembership(user_id, selectedPropertyId);
  
      // Check conversation message limit (5 follow-up questions = 6 total messages including initial)
      // if (conversation_id && messageCount >= 6) {
      //   return res.status(400).json({
      //     success: false,
      //     message: 'Conversation limit reached. You can ask up to 5 follow-up questions per conversation. Please start a new conversation.',
      //     conversationEnded: true
      //   });
      // }
  
      // Build conversation history for OpenAI
      // Historical generated answers have no verified document provenance. Read
      // current evidence again rather than replaying withdrawn source material.
      const conversationHistory = [];
      conversationHistory.push(...previousChats.filter(chat => chat.evidence_scope?.kind === 'public').flatMap(chat => [
        {role:'user',content:chat.userMessage},{role:'assistant',content:chat.assistantReply}
      ]));
  
      // Check if user wants to save this conversation and validate saved conversation limit
      let savedConversationsCount = 0;
      let isConversationAlreadySaved = null;
      
      if (is_saved) {
        // Parallelize saved conversation checks
        [savedConversationsCount, isConversationAlreadySaved] = await Promise.all([
          ChatHistory.count({
            where: {
              user_id: parseInt(user_id),
              is_saved: true
            },
            distinct: true,
            col: 'conversation_id'
          }),
          ChatHistory.findOne({
            where: {
              user_id: parseInt(user_id),
              conversation_id: currentConversationId,
              is_saved: true
            }
          })
        ]);
  
        // If trying to save a new conversation and already at limit
        if (!isConversationAlreadySaved && savedConversationsCount >= 3) {
          return res.status(400).json({
            success: false,
            message: 'You can only save up to 3 different conversations. Please unsave an existing conversation first.',
            savedConversationsLimit: true
          });
        }
      }
  
      if (surveyHandoff.isSurveyRequest(userMessage) && !concernHandoff.isConcernRequest(userMessage)) {
        // Private survey prompts never reach generic AI, embeddings or web search.
        let existingSurveyChat = null;
        if (req.body.surveyContext?.chatHistoryId != null) {
          existingSurveyChat = await ChatHistory.findOne({where:{id:req.body.surveyContext.chatHistoryId, user_id:parseInt(user_id)}});
          if (!existingSurveyChat || existingSurveyChat.action?.actionId !== surveyHandoff.actionId || existingSurveyChat.userMessage !== userMessage) {
            return res.status(404).json({success:false,message:'Survey conversation not found'});
          }
          if (conversation_id && conversation_id !== existingSurveyChat.conversation_id) {
            return res.status(400).json({success:false,message:'Survey conversation does not match'});
          }
          selectedPropertyId = propertyId || property_id || req.body.surveyContext?.propertyId || chatScope.propertyForRow(existingSurveyChat);
          if (selectedPropertyId) await UnifiedRetrievalService.requirePropertyMembership(user_id, selectedPropertyId);
          currentConversationId = existingSurveyChat.conversation_id;
          previousChats = await ChatHistory.findAll({where:{user_id:parseInt(user_id),conversation_id:currentConversationId},order:[['createdAt','ASC']]});
          messageCount = previousChats.length;
          const surveyScope = chatScope.resolve(selectedPropertyId, previousChats);
          selectedPropertyId = surveyScope.propertyId;
          previousChats = surveyScope.history;
          if (selectedPropertyId) await UnifiedRetrievalService.requirePropertyMembership(user_id, selectedPropertyId);
        }
        const supportedSurveyOperation = surveyHandoff.isFindingsRequest(userMessage);
        const result = !supportedSurveyOperation
          ? {status:'unsupported', message:'I can check survey findings here. This request needs a different document operation.'}
          : await require('../../services/surveyFindingService').answer(user_id, {
          propertyId: selectedPropertyId || req.body.surveyContext?.propertyId,
          documentId: req.body.surveyContext?.documentId,
          question: userMessage
        });
        const surveyTurn = {user_id:parseInt(user_id), conversation_id:currentConversationId, property_id:result.propertyId || selectedPropertyId || null, userMessage,
          assistantReply: !supportedSurveyOperation ? result.message : surveyHandoff.signedInReply,
          action: !supportedSurveyOperation ? null : surveyHandoff.actionForRequest(result)};
        const savedChat = existingSurveyChat
          ? await existingSurveyChat.update(surveyTurn)
          : await ChatHistory.create({...surveyTurn,is_saved});
        const chatHistory = [...previousChats.filter(chat => chat.id !== savedChat.id), savedChat].map(chat => ({id:chat.id,
          userMessage:chat.userMessage, assistantReply:chat.id === savedChat.id ? chat.assistantReply : recheckedStoredReply(chat),
          ...surveyHandoff.offerForStoredReply(chat),
          ...(manualHandoffEnabled && manualHandoff.offerForStoredReply(chat))}));
        const totalSurveyMessages = messageCount + (existingSurveyChat ? 0 : 1);
        return res.status(201).json({success:true, message:'Chat processed successfully', data:{
          ...surveyHandoff.offerForStoredReply(savedChat), conversation_id:currentConversationId,
          chatHistory, savedChat, is_saved, surveyResult:result,
          remainingQuestions:Math.max(0, 6-totalSurveyMessages), conversationEnded:totalSurveyMessages>=6,
          savedConversationsCount:savedConversationsCount+(is_saved&&!isConversationAlreadySaved?1:0),
          maxSavedConversations:3}});
      }

      if (!selectedPropertyId && !assistanceIntent && (chatScope.isHomeQuestion(userMessage) || require("../../services/askGaragePurchase").isPurchaseRequest(userMessage) || require("../../services/askSaleReview").isSaleRequest(userMessage) || concernHandoff.isConcernRequest(userMessage))) {
        const properties = await chatScope.homeChoices(user_id);
        if (properties.length === 1) {
          selectedPropertyId = properties[0].id;
          previousChats = chatScope.resolve(selectedPropertyId, previousChats).history;
        }
        else {
          const assistantReply = properties.length ? 'Which home is this question about?' : 'Add a home so I can check its private records.';
          const turn = {user_id:parseInt(user_id),conversation_id:currentConversationId,userMessage,assistantReply,property_id:null,
            action:{actionId:'select_chat_home'},is_saved};
          const savedChat = homeContinuation ? await homeContinuation.update(turn) : await ChatHistory.create(turn);
          return res.status(201).json({success:true,data:{conversation_id:currentConversationId,savedChat,
            chatHistory:[savedChat],actions:[savedChat.action],homeContext:{status:properties.length?'property_required':'property_missing',properties,chatHistoryId:savedChat.id}}});
        }
      }
      if (concernHandoff.isConcernRequest(userMessage) || req.body.concernContext) {
        let continuation = homeContinuation;
        if (req.body.concernContext) {
          continuation = await ChatHistory.findOne({where:{id:req.body.concernContext.chatHistoryId,user_id:parseInt(user_id)}});
          if (!continuation || ![concernHandoff.actionId,'read_property_concern'].includes(continuation.action?.actionId) || continuation.userMessage !== userMessage || Number(continuation.property_id) !== Number(selectedPropertyId) || (conversation_id && conversation_id !== continuation.conversation_id)) {
            return res.status(404).json({success:false,message:'Concern conversation not found'});
          }
          currentConversationId = continuation.conversation_id;
        }
        const requestedConcernId = req.body.concernContext?.concernId || (continuation?.action?.actionId === 'read_property_concern' ? continuation.action.concernId : undefined);
        if (requestedConcernId && !(continuation.action?.actionId === 'read_property_concern' ? continuation.action.concernId === requestedConcernId : continuation.action.options?.some(o=>o.concernId === requestedConcernId))) {
          return res.status(404).json({success:false,message:'Concern conversation not found'});
        }
        if (continuation && req.body.is_saved === undefined) is_saved = continuation.is_saved;
        let savedChat;
        let safeAction;
        const result = await concernHandoff.execute(user_id,selectedPropertyId,userMessage,requestedConcernId,async (current,transaction) => {
          safeAction = current.action ? {...current.action,options:current.action.options.map(({concernId})=>({concernId}))} : current.concernId ? {actionId:'read_property_concern',propertyId:selectedPropertyId,concernId:current.concernId} : continuation?.action || null;
          const turn = {user_id:parseInt(user_id),conversation_id:currentConversationId,userMessage,assistantReply:concernHandoff.storedReply,property_id:selectedPropertyId,action:safeAction,evidence_scope:{kind:'private',concern:true},is_saved};
          if (continuation) {
            const actionChanged = JSON.stringify(continuation.action) !== JSON.stringify(safeAction);
            const scopeChanged = Number(continuation.property_id) !== Number(selectedPropertyId) || !continuation.evidence_scope?.concern;
            savedChat = scopeChanged ? await continuation.update(turn,{transaction}) : actionChanged || continuation.is_saved !== is_saved ? await continuation.update({action:safeAction,is_saved},{transaction}) : continuation;
          } else savedChat = await ChatHistory.create(turn,{transaction});
        });
        const actions = result.action ? [result.action] : safeAction?.actionId === 'read_property_concern' ? [safeAction] : [];
        const safeChat = {...savedChat.toJSON(),assistantReply:result.assistantReply,actions};
        return res.status(201).json({success:true,data:{conversation_id:currentConversationId,savedChat:safeChat,chatHistory:[safeChat],actions,concernAccount:result,is_saved}});
      }
      if (selectedPropertyId) {
        const purchaseResult = await require('../../services/askGaragePurchase').execute(
          user_id, selectedPropertyId, userMessage
        );
        if (purchaseResult) {
          const turn = {
            user_id: parseInt(user_id), conversation_id: currentConversationId,
            userMessage, assistantReply: purchaseResult.assistantReply,
            property_id: selectedPropertyId,
            evidence_scope: {kind: 'private', purchase: true}, is_saved
          };
          const savedChat = homeContinuation
            ? await homeContinuation.update(turn)
            : await ChatHistory.create(turn);
          return res.status(201).json({success: true, data: {
            conversation_id: currentConversationId, savedChat,
            chatHistory: [savedChat], purchaseResult, is_saved
          }});
        }
      }
      if (selectedPropertyId) {
        const saleResult = await require('../../services/askSaleReview').execute(user_id, selectedPropertyId, userMessage);
        if (saleResult) {
          const turn = {user_id:parseInt(user_id),conversation_id:currentConversationId,userMessage,
            assistantReply:saleResult.assistantReply,property_id:selectedPropertyId,evidence_scope:{kind:'private',sale:true},is_saved};
          const savedChat = homeContinuation ? await homeContinuation.update(turn) : await ChatHistory.create(turn);
          return res.status(201).json({success:true,data:{conversation_id:currentConversationId,savedChat,chatHistory:[savedChat],saleResult,is_saved}});
        }
      }
      if (selectedPropertyId) {
        const handover=await require('../../services/askHomeHandover').execute(user_id,selectedPropertyId,userMessage);
        if(handover){
          const turn={user_id:parseInt(user_id),conversation_id:currentConversationId,userMessage,assistantReply:handover.assistantReply,property_id:selectedPropertyId,action:handover.action,evidence_scope:{kind:'private',handover:true},is_saved};
          const savedChat=homeContinuation?await homeContinuation.update(turn):await ChatHistory.create(turn);
          return res.status(201).json({success:true,data:{conversation_id:currentConversationId,savedChat,chatHistory:[{id:savedChat.id,userMessage,assistantReply:handover.assistantReply,actions:handover.action?[handover.action]:[]}],actions:handover.action?[handover.action]:[],is_saved}});
        }
      }
      // Parallelize unified retrieval, web search, and saved count fetch (if needed) for better performance
      const offerManual = assistanceIntent;
      const externalQuery = chatScope.externalQuery(userMessage, selectedPropertyId, previousChats);
      const searchWeb = search_web === true && !offerManual && Boolean(externalQuery);
      const parallelTasks = [
        offerManual ? UnifiedRetrievalService.actionContext(user_id, selectedPropertyId) :
        UnifiedRetrievalService.assembleAssistantContext({
          query: userMessage,
          userId: user_id,
          propertyId: selectedPropertyId,
          includeUserDocuments: Boolean(selectedPropertyId)
        }).catch(err => {
          if (err.name === 'UnifiedRetrievalAccessError') {
            throw err;
          }
          console.error('Error assembling unified retrieval context:', err);
          return UnifiedRetrievalService.emptyContext(
            userMessage,
            {
              userId: parseInt(user_id),
              propertyId: selectedPropertyId || null,
              userDocumentScope: selectedPropertyId
                ? 'selected_property_documents'
                : 'none'
            },
            [err.message]
          );
        }),
        searchWeb ? WebSearchService.searchWeb(externalQuery, 5).catch(err => {
          console.error('Error performing web search:', err);
          return { sources: [], content: '', hasResults: false };
        }) : Promise.resolve({ sources: [], content: '', hasResults: false })
      ];
      
      // Add saved count fetch if we don't already have it (when is_saved is false)
      if (!is_saved) {
        parallelTasks.push(
          ChatHistory.count({
            where: {
              user_id: parseInt(user_id),
              is_saved: true
            },
            distinct: true,
            col: 'conversation_id'
          })
        );
      }
      
      const results = await Promise.all(parallelTasks);
      const retrievalContext = results[0];
      const webSearchResultsResult = results[1];
      
      // Update saved count if we fetched it
      if (!is_saved && results.length > 2) {
        savedConversationsCount = results[2];
      }
  
      let webSearchResults = webSearchResultsResult;

      // Build combined context with all sources (unified retrieval + optional web search)
      let relevantContext = retrievalContext.contextText || '';
      if (webSearchResults.hasResults && webSearchResults.content) {
        const webSources = (webSearchResults.sources || [])
          .map((source, index) => {
            const title = source.title || `Web source ${index + 1}`;
            return `${index + 1}. ${title}${source.url ? ` - ${source.url}` : ''}`;
          })
          .join('\n');
        const webContext = [
          '**External/web source context:**',
          webSearchResults.content,
          webSources ? `**External/web sources:**\n${webSources}` : null
        ].filter(Boolean).join('\n\n');

        relevantContext = relevantContext
          ? `${relevantContext}\n\n${webContext}`
          : webContext;
      }

      // Create messages array with system message, history, and current message
      // If we have relevant context, include it with the user message
      const userMessageWithContext = relevantContext 
        ? `${userMessage}\n\n${relevantContext}`
        : userMessage;

      const messages = [
        systemMessage,
        ...conversationHistory,
        { role: 'user', content: userMessageWithContext }
      ];

      // Generate AI response using OpenAI with RAG context
      let assistantReply;
      
      try {
        if (offerManual) {
          assistantReply = manualHandoff.reply;
        } else if (retrievalContext.sourceSummary.sourceClasses?.includes('uploaded_user_document')) {
          assistantReply = await reviewDocumentAnswer({ client: openai, model: 'gpt-4o-mini', question: userMessage, context: relevantContext, priorQuestions: [] });
        } else {
        const response = await openai.chat.completions.create({
          model: 'gpt-4o-mini', // Faster than gpt-4, still excellent quality
          messages,
          temperature: 0,
          max_tokens: 1000
        });

        assistantReply = response.choices[0].message.content;
        }
      } catch (openaiError) {
        console.error('❌ OpenAI error:', openaiError.message);
        throw openaiError;
      }
  
      let applianceAction = null;
      if (offerManual) {
        applianceAction = manualHandoff.actionForRequest(selectedPropertyId);
        const context = req.body.applianceContext;
        if (context?.itemId != null && String(context.homeId) === String(selectedPropertyId)) {
          if (!['string','number'].includes(typeof context.itemId)) {
            throw new (require('../../services/itemContract').ItemError)('Invalid appliance identifier');
          }
          const scopedItem = await require('../../models/homeItem').findOne({where:{
            id:require('../../services/itemContract').id(context.itemId), property_id:selectedPropertyId, archived:false
          }});
          if (scopedItem?.record?.category === 'appliance') {
            applianceAction = manualHandoff.actionForRequest(selectedPropertyId, {homeId:selectedPropertyId,itemId:scopedItem.id,itemSelection:context.itemSelection});
          }
        }
      }
      // Save to DB with conversation ID and is_saved flag
      const chatTurn = {
        user_id: parseInt(user_id),
        conversation_id: currentConversationId,
        property_id: selectedPropertyId,
        evidence_scope: {homeRequest:Boolean(homeContinuation),kind: !chatScope.isPrivate(userMessage,selectedPropertyId) &&
          !retrievalContext.sourceSummary.sourceClasses?.some(source => ['uploaded_user_document','property_record'].includes(source)) ? 'public' : 'private'},
        userMessage,
        assistantReply,
        action: applianceAction,
        is_saved: is_saved
      };
      const savedChat = homeContinuation ? await homeContinuation.update(chatTurn) : await ChatHistory.create(chatTurn);

      if (selectedPropertyId) {
        PilotAnalyticsService.recordEvent({
          eventName: "property_chat_question",
          userId: user_id,
          propertyId: selectedPropertyId,
          sourceType: "system",
          sourceModel: "ChatHistory",
          sourceId: savedChat.id,
          metadata: {
            hasPropertyContext: true,
            isFollowUp: Boolean(conversation_id),
          },
        }).catch((analyticsError) => {
          console.error("Pilot event capture failed:", analyticsError.message);
        });
      }
  
      // Calculate message counts without redundant queries (use data we already have)
      const totalMessages = messageCount + (homeContinuation ? 0 : 1);
      const isConversationEnded = totalMessages >= 6;
      const remainingQuestions = Math.max(0, 6 - totalMessages);
  
      // Update saved conversations count if we just saved (increment by 1 if it's a new saved conversation)
      const currentSavedCount = is_saved && !isConversationAlreadySaved 
        ? savedConversationsCount + 1 
        : savedConversationsCount;
  
      // Build chat history array from existing data + new message (avoid redundant query)
      const chatHistoryArray = previousChats.filter(chat => chat.id !== savedChat.id).map(chat => ({
        id: chat.id,
        userMessage: chat.userMessage,
        assistantReply: recheckedStoredReply(chat),
        ...surveyHandoff.offerForStoredReply(chat),
        ...(manualHandoffEnabled && manualHandoff.offerForStoredReply(chat))
      }));
      // Add the newly saved message
      chatHistoryArray.push({
        id: savedChat.id,
        userMessage: savedChat.userMessage,
        assistantReply: savedChat.assistantReply,
        ...surveyHandoff.offerForStoredReply(savedChat),
        ...(manualHandoffEnabled && manualHandoff.offerForStoredReply(savedChat))
      });
  
      return res.status(201).json({
        success: true,
        message: 'Chat processed successfully',
        data: {
          ...surveyHandoff.offerForStoredReply(savedChat),
        ...(manualHandoffEnabled && manualHandoff.offerForStoredReply(savedChat)),
          conversation_id: currentConversationId,
          propertyId: selectedPropertyId,
          remainingQuestions: remainingQuestions,
          conversationEnded: isConversationEnded,
          is_saved: is_saved,
          savedConversationsCount: currentSavedCount,
          maxSavedConversations: 3,
          chatHistory: chatHistoryArray, // All chat history as array
          savedChat: {
            id: savedChat.id,
            userMessage: savedChat.userMessage,
            assistantReply: savedChat.assistantReply,
            is_saved: savedChat.is_saved,
            createdAt: savedChat.createdAt
          },
          ragContext: {
            hasContext: relevantContext.length > 0,
            contextLength: relevantContext.length,
            sourceClasses: [
              ...(retrievalContext.sourceSummary.sourceClasses || []),
              ...(webSearchResults.hasResults ? ['external_web_source'] : [])
            ],
            counts: {
              uploadedUserDocuments: retrievalContext.sourceSummary.uploadedUserDocuments,
              propertyRecords: retrievalContext.sourceSummary.propertyRecords,
              homeTruthGuidance: retrievalContext.sourceSummary.homeTruthGuidance,
              webSources: webSearchResults.sources?.length || 0
            },
            scope: retrievalContext.scope,
            errors: retrievalContext.sourceSummary.errors
          },
          webSearch: {
            performed: searchWeb,
            hasResults: webSearchResults.hasResults,
            sourcesCount: webSearchResults.sources?.length || 0,
            error: webSearchResults.error || null
          }
        }
      });
  
    } catch (error) {
      console.error('Error processing chat message:', error);
      
      if (error.name === 'SurveyFindingError') {
        return res.status(error.statusCode || 400).json({success:false, message:error.message});
      }

      if (error.name === 'SequelizeForeignKeyConstraintError') {
        return res.status(400).json({
          success: false,
          message: 'Invalid user reference',
          error: 'The specified user does not exist'
        });
      }

      if (error instanceof require('../../services/itemContract').ItemError || error.name === 'UnifiedRetrievalAccessError') {
        return res.status(error.statusCode || 400).json({
          success: false,
          message: error.message
        });
      }
  
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  // New method to save/unsave existing conversations
  async toggleConversationSaved(req, res) {
    try {
      const user_id = req.user?.id;
      // const { conversation_id } = req.params;
      const { is_saved,conversation_id } = req.body;
      
      

      if (!user_id || !conversation_id || typeof is_saved !== 'boolean') {
        return res.status(400).json({
          success: false,
          message: 'user_id, conversation_id, and is_saved (boolean) are required'
        });
      }

      // Check if conversation exists for user
      const conversationExists = await ChatHistory.findOne({
        where: {
          user_id: parseInt(user_id),
          conversation_id: conversation_id
        }
      });

      if (!conversationExists) {
        return res.status(404).json({
          success: false,
          message: 'Conversation not found'
        });
      }

      // If trying to save, check the limit
      if (is_saved) {
        const savedConversationsCount = await ChatHistory.count({
          where: {
            user_id: parseInt(user_id),
            is_saved: true,
            conversation_id: { [Op.ne]: conversation_id } // Exclude current conversation
          },
          distinct: true,
          col: 'conversation_id'
        });

        if (savedConversationsCount >= 3) {
          return res.status(400).json({
            success: false,
            message: 'You can only save up to 3 different conversations. Please unsave an existing conversation first.',
            savedConversationsLimit: true
          });
        }
      }

      // Update all messages in the conversation
      const [updatedCount] = await ChatHistory.update(
        { is_saved: is_saved },
        {
          where: {
            user_id: parseInt(user_id),
            conversation_id: conversation_id
          }
        }
      );

      // Get updated saved conversations count
      const currentSavedCount = await ChatHistory.count({
        where: {
          user_id: parseInt(user_id),
          is_saved: true
        },
        distinct: true,
        col: 'conversation_id'
      });

      return res.status(200).json({
        success: true,
        message: `Conversation ${is_saved ? 'saved' : 'unsaved'} successfully`,
        data: {
          conversation_id: conversation_id,
          is_saved: is_saved,
          updatedMessages: updatedCount,
          savedConversationsCount: currentSavedCount,
          maxSavedConversations: 3
        }
      });

    } catch (error) {
      console.error('Error toggling conversation saved status:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  // Updated getUserChatHistory to include saved status
  async getUserChatHistory(req, res) {
    const paging = chatPagination(req.query);
    if (!paging) return res.status(400).json({ success: false, message: 'page must be a positive integer and limit must be between 1 and 100' });
    try {
      const user_id = req.user?.id || req.query.user_id;
      const { conversation_id, saved_only = false } = req.query;
      const { page, limit, offset } = paging;

      if (!user_id) {
        return res.status(400).json({
          success: false,
          message: 'user_id is required'
        });
      }

      const userExists = await User.findByPk(user_id);
      if (!userExists) {
        return res.status(404).json({
          success: false,
          message: 'User not found'
        });
      }

      const whereClause = { user_id: parseInt(user_id) };
      if (conversation_id) {
        whereClause.conversation_id = conversation_id;
      }
      if (saved_only === 'true') {
        whereClause.is_saved = true;
      }


      const { count, rows: chatHistory } = await ChatHistory.findAndCountAll({
        where: whereClause,
        order: [['createdAt', 'DESC'], ['id', 'DESC']],
        limit: parseInt(limit),
        offset: offset
      });

      // Keep pagination stable while hiding individually unavailable home rows.
      const unavailableHomes = new Set();
      for (const propertyId of new Set(chatHistory.map(chatScope.propertyForRow).filter(Boolean))) {
        try { await UnifiedRetrievalService.requirePropertyMembership(user_id, propertyId); }
        catch (error) {
          if (error.name !== 'UnifiedRetrievalAccessError') throw error;
          unavailableHomes.add(String(propertyId));
        }
      }
      // Group by conversation for better organization
      const conversationGroups = {};
      chatHistory.forEach(chat => {
        const unavailable = unavailableHomes.has(String(chatScope.propertyForRow(chat)));
        const convId = chat.conversation_id || 'default';
        if (!conversationGroups[convId]) {
          conversationGroups[convId] = {
            conversation_id: convId,
            messages: [],
            messageCount: 0,
            isComplete: false,
            is_saved: chat.is_saved
          };
        }
        conversationGroups[convId].messages.push({
          ...(unavailable ? {id:chat.id, conversation_id:convId, userMessage:'Home conversation unavailable', action:null, property_id:null} : (chat.toJSON ? chat.toJSON() : chat)),
          assistantReply: unavailable ? 'Access to this home is no longer available.' : recheckedStoredReply(chat),
          ...(!unavailable && surveyHandoff.offerForStoredReply(chat)),
          ...(!unavailable && ['select_chat_home','review_home_handover','select_property_concern','read_property_concern'].includes(chat.action?.actionId) ? {actions:[chat.action]} : {}),
          ...(!unavailable && manualHandoffEnabled && manualHandoff.offerForStoredReply(chat))
        });
        conversationGroups[convId].messageCount++;
        conversationGroups[convId].isComplete = conversationGroups[convId].messageCount >= 6;
      });

      return res.status(200).json({ 
        success: true,
        message: 'Chat history retrieved successfully',
        data: {
          conversations: conversationGroups,
          totalCount: count,
          currentPage: parseInt(page),
          totalPages: Math.ceil(count / limit),
          hasMore: offset + chatHistory.length < count
        }
      });

    } catch (error) {
      console.error('Error retrieving chat history:', error);
      if (error.name === 'UnifiedRetrievalAccessError') return res.status(error.statusCode || 404).json({success:false,message:error.message});
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  // Alternative approach without sequelize.fn - using raw queries or multiple queries
  async getConversationList(req, res) {
    const paging = chatPagination(req.query);
    if (!paging) return res.status(400).json({ success: false, message: 'page must be a positive integer and limit must be between 1 and 100' });
    try {
      const user_id = req.user?.id;
      const { saved_only = false } = req.query;

      if (!user_id) {
        return res.status(400).json({
          success: false,
          message: 'user_id is required'
        });
      }

      const savedOnly = saved_only === 'true';
      const replacements = { userId: Number(user_id), savedOnly, limit: paging.limit, offset: paging.offset };
      const groups = await ChatHistory.sequelize.query(`
        SELECT conversation_id, MAX(createdAt) AS lastMessageAt, COUNT(*) AS messageCount,
               MIN(id) AS previewId, MAX(id) AS latestId
        FROM chat_histories
        WHERE user_id = :userId AND (:savedOnly = false OR is_saved = true)
        GROUP BY conversation_id
        ORDER BY lastMessageAt DESC, conversation_id DESC
        LIMIT :limit OFFSET :offset`, { replacements, type: QueryTypes.SELECT });
      const [{ totalCount }] = await ChatHistory.sequelize.query(`
        SELECT COUNT(*) AS totalCount FROM (
          SELECT conversation_id FROM chat_histories
          WHERE user_id = :userId AND (:savedOnly = false OR is_saved = true)
          GROUP BY conversation_id
        ) conversations`, { replacements, type: QueryTypes.SELECT });
      // At most two records per displayed conversation, never its entire history.
      const previewIds = groups.flatMap(group => [group.previewId, group.latestId]);
      const previews = previewIds.length ? await ChatHistory.findAll({
        where: { user_id: Number(user_id), id: { [Op.in]: previewIds } },
        attributes: ['id', 'userMessage', 'is_saved', 'property_id', 'action', 'evidence_scope'],
      }) : [];
      const byId = new Map(previews.map(row => [Number(row.id), row]));
      const conversationList = groups.map(group => ({
        conversation_id: group.conversation_id,
        lastMessageAt: group.lastMessageAt,
        messageCount: Number(group.messageCount),
        isComplete: Number(group.messageCount) >= 6,
        remainingQuestions: Math.max(0, 6 - Number(group.messageCount)),
        is_saved: Boolean(byId.get(Number(group.latestId))?.is_saved),
        preview: byId.get(Number(group.previewId))?.evidence_scope?.kind !== 'public'
          ? 'Private home conversation'
          : byId.get(Number(group.previewId))?.userMessage
          ? byId.get(Number(group.previewId)).userMessage.substring(0, 100) + '...'
          : 'No messages',
      }));

      // Get saved conversations count
      const savedConversationsCount = await ChatHistory.count({
        where: {
          user_id: parseInt(user_id),
          is_saved: true
        },
        distinct: true,
        col: 'conversation_id'
      });

      return res.status(200).json({
        success: true,
        message: 'Conversation list retrieved successfully',
        data: {
          conversations: conversationList,
          totalCount: Number(totalCount),
          currentPage: paging.page,
          totalPages: Math.ceil(Number(totalCount) / paging.limit),
          hasMore: paging.offset + groups.length < Number(totalCount),
          savedConversationsCount: savedConversationsCount,
          maxSavedConversations: 3
        }
      });

    } catch (error) {
      console.error('Error retrieving conversation list:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  // Anonymous guest chat: 5 messages per session, persisted in GuestChatSession, RAG-enabled
  async handleAnonymousChat(req, res) {
    try {
      const { userMessage, sessionId } = req.body;

      if (!userMessage || typeof userMessage !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'userMessage is required and must be a string'
        });
      }

      if (sessionId != null && (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 255)) {
        return res.status(400).json({success: false, message: 'Invalid sessionId'});
      }
      const currentSessionId = sessionId || `anon_${require('node:crypto').randomUUID()}`;
      const Claim = require('../../models/guestChatClaim');
      const prior = await Claim.findByPk(currentSessionId);
      if (prior?.user_id != null) return res.status(409).json({success: false, sessionExpired: true, message: 'Guest session has already been claimed'});

      // Enforce 5 user messages per session from DB (source of truth)
      const existingCount = await GuestChatSession.count({
        where: { session_id: currentSessionId }
      });

      if (existingCount >= 5) {
        return res.status(400).json({
          success: false,
          message: 'To continue chatting with HomeTruth, please log in or register for unlimited chats.',
          conversationEnded: true,
          session_id: currentSessionId
        });
      }

      const surveyIntent = surveyHandoff.isSurveyRequest(userMessage);
      const surveyOffer = surveyIntent && surveyHandoff.isFindingsRequest(userMessage);
      // Anonymous sessions have no authenticated home record. Never guess a personal date.
      const serviceDate = /\b(?:when|last service date|date of)\b/i.test(userMessage) &&
        /\b(?:was|last|previous)\b/i.test(userMessage) && /\bservic(?:e|ed|ing)\b/i.test(userMessage);
      const assistantReply = serviceDate && !surveyIntent
        ? "The last service date is unknown here. Sign in to keep this question and prepare a private request for the service record."
        : surveyIntent ? (surveyOffer ? surveyHandoff.reply : 'This request needs a different document operation. I can check survey findings after you log in.') : manualHandoffEnabled && manualHandoff.isAssistanceRequest(userMessage)
        ? manualHandoff.reply
        : await answerGuestQuestion(userMessage, currentSessionId);

      // Recheck admission at commit under the same lock as claim. A reply that
      // completed while login claimed its session must never be reported saved.
      const newMessageCount = await require('../../services/guestChatSessionLock')(
        {db: GuestChatSession.sequelize, Claim}, currentSessionId, async (receipt, transaction) => {
          if (receipt.user_id !== null) throw Object.assign(new Error('Guest session has already been claimed'), {statusCode:409, sessionExpired:true});
          const count = await GuestChatSession.count({where:{session_id:currentSessionId}, transaction});
          if (count >= 5) throw Object.assign(new Error('Please log in or register to continue chatting.'), {statusCode:400});
          await GuestChatSession.create({session_id:currentSessionId, user_message:userMessage, assistant_reply:assistantReply,
            action: surveyOffer ? surveyHandoff.actionForRequest() : manualHandoffEnabled && manualHandoff.isManualRequest(userMessage) ? manualHandoff.actionForRequest(null, null) : null}, {transaction});
          return count + 1;
        });

      const remainingQuestions = Math.max(0, 5 - newMessageCount);

      return res.status(200).json({
        success: true,
        message: 'Chat processed successfully',
        data: {
          ...(manualHandoffEnabled && manualHandoff.offerForStoredReply({userMessage, assistantReply})),
          ...(surveyOffer ? {actions:[surveyHandoff.actionForRequest()]} : {}),
          reply: assistantReply,
          session_id: currentSessionId,
          messageCount: newMessageCount,
          remainingQuestions: remainingQuestions,
          conversationEnded: newMessageCount >= 5
        }
      });

    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({success:false, message:error.message, ...(error.sessionExpired ? {sessionExpired:true} : {})});
      console.error('Error processing anonymous chat message:', error);

      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  // Claim guest session after login: copy GuestChatSession -> ChatHistory for authenticated user
  async claimGuestSession(req, res) {
    try {
      const user_id = req.user?.id;
      const { guest_session_id } = req.body;

      if (!user_id || !guest_session_id || typeof guest_session_id !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'guest_session_id is required and user must be authenticated'
        });
      }

      const claim = require('../../services/guestChatClaim');
      const result = await claim({
        db: ChatHistory.sequelize, ChatHistory, GuestChatSession,
        Claim: require('../../models/guestChatClaim')
      }, {userId: Number(user_id), sessionId: guest_session_id});
      return res.status(200).json({success: true, data: result});

    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({success: false, message: error.message});
      console.error('Error claiming guest session:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  async deleteConversation(req, res) {
    try {
      const user_id = req.user?.id;
      const { conversationId } = req.params;

      if (!user_id || !conversationId) {
        return res.status(400).json({
          success: false,
          message: 'user_id and conversationId are required'
        });
      }

      const deletedCount = await ChatHistory.destroy({
        where: { 
          user_id: parseInt(user_id),
          conversation_id: conversationId
        }
      });

      if (deletedCount === 0) {
        return res.status(404).json({
          success: false,
          message: 'Conversation not found'
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Conversation deleted successfully',
        data: { deletedMessages: deletedCount }
      });

    } catch (error) {
      console.error('Error deleting conversation:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  },

  async getConversationStatus(req, res) {
    try {
      const user_id = req.user?.id;
      const { conversationId } = req.params;

      if (!user_id || !conversationId) {
        return res.status(400).json({
          success: false,
          message: 'user_id and conversationId are required'
        });
      }

      const conversationData = await ChatHistory.findOne({
        where: { 
          user_id: parseInt(user_id),
          conversation_id: conversationId
        },
        attributes: ['is_saved']
      });

      if (!conversationData) {
        return res.status(404).json({
          success: false,
          message: 'Conversation not found'
        });
      }

      const messageCount = await ChatHistory.count({
        where: { 
          user_id: parseInt(user_id),
          conversation_id: conversationId
        }
      });

      const remainingQuestions = Math.max(0, 6 - messageCount);
      const isComplete = messageCount >= 6;

      return res.status(200).json({
        success: true,
        data: {
          conversation_id: conversationId,
          messageCount,
          remainingQuestions,
          isComplete,
          is_saved: conversationData.is_saved,
          maxMessages: 6
        }
      });

    } catch (error) {
      console.error('Error getting conversation status:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: env.nodeEnv === 'development' ? error.message : 'Something went wrong'
      });
    }
  }
};

module.exports = chatController;
