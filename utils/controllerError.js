module.exports = function controllerError(domain, publicFields = []) {
  return (res, error) => {
    const code = error?.statusCode;
    const status = Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
    const body = { success: false, message: `${domain} request failed` };
    if (status >= 500) {
      console.error(`${domain} error:`, error);
    } else {
      body.message = error.message || body.message;
      for (const field of publicFields) body[field] = error[field];
    }
    return res.status(status).json(body);
  };
};
