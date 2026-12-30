const { createHash } = require('node:crypto');

const mimeTypes = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.txt': 'text/plain',
  '.html': 'text/html',
  '.htm': 'text/html',
};

// Shared knowledge only. Private uploads use the UserDocument preview contract.
function documentMetadata(doc) {
  let domain = doc.source || '';
  if (doc.url) {
    try {
      domain = new URL(doc.url).hostname.replace(/^www\./, '');
    } catch {
      // Keep the supplied source for legacy invalid URLs.
    }
  }
  const date = doc.processedAt ? new Date(doc.processedAt).toLocaleString('en-US', {
    month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit',
    minute: '2-digit', second: '2-digit', hour12: true,
  }) : null;
  return {
    id: doc.id,
    document_id: doc.documentId,
    document_hash: createHash('sha256').update((doc.sessionId || '') + String(doc.id)).digest('hex'),
    source_url: domain,
    mime_type: mimeTypes[doc.fileType?.toLowerCase()] || doc.fileType || 'text/plain',
    tags: Array.isArray(doc.tags) ? doc.tags : (doc.tags ? [doc.tags] : []),
    processed_at_formatted: date,
  };
}

function listEntry(doc) {
  const metadata = documentMetadata(doc);
  return {
    ...metadata,
    session_id: doc.sessionId,
    title: doc.title || doc.originalName || 'Untitled',
    chunks_count: doc.chunksCount || 0,
    url: doc.url || null,
    source: doc.source || null,
    file_type: metadata.mime_type,
    file_extension: doc.fileType || '',
    file_size: doc.fileSize || 0,
    category: doc.category || null,
    priority: doc.priority || 'Normal',
    entry_method: doc.entryMethod || 'unknown',
    processed_at: metadata.processed_at_formatted,
    processed_at_raw: doc.processedAt,
    created_at: doc.createdAt,
    has_url: !!doc.url,
    text_available: Number(doc.get('text_length')) > 0,
    metadata: { filename: doc.filename, original_name: doc.originalName },
  };
}

module.exports = { documentMetadata, listEntry };
