const fs = require('fs');
const path = require('path');
const multer = require('multer');

function createDocumentUpload(destination, extensions, supportedTypes) {
  return multer({
    storage: multer.diskStorage({
      destination(req, file, cb) {
        try {
          fs.mkdirSync(destination, { recursive: true });
        } catch (error) {
          return cb(error);
        }
        cb(null, destination);
      },
      filename(req, file, cb) {
        const suffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, file.fieldname + '-' + suffix + path.extname(file.originalname));
      },
    }),
    fileFilter(req, file, cb) {
      if (extensions.includes(path.extname(file.originalname).toLowerCase())) return cb(null, true);
      cb(new Error('Unsupported file type. Supported types: ' + supportedTypes));
    },
    limits: { fileSize: 10 * 1024 * 1024 },
  });
}

exports.libraryUpload = destination => createDocumentUpload(destination, ['.pdf', '.docx', '.txt'], 'PDF, DOCX, TXT');
exports.privateUpload = destination => createDocumentUpload(destination, ['.pdf', '.docx', '.jpg', '.jpeg', '.png'], 'PDF, DOCX, JPG, PNG');
