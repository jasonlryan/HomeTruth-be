"use strict";
const path = require('node:path');
const DEFAULT_PROJECT = 'hometruth-investor-demo';
function projectDirectory(root, project = DEFAULT_PROJECT) {
  const name = project || DEFAULT_PROJECT;
  if (name === DEFAULT_PROJECT) return path.join(root, '.investor-demo');
  if (!/^hometruth-investor-demo-[a-z0-9][a-z0-9_-]*$/.test(name)) {
    throw new Error('Invalid demo Compose project name');
  }
  return path.join(root, '.investor-demo', 'projects', name);
}
module.exports = { DEFAULT_PROJECT, projectDirectory };
