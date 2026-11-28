'use strict';

const backend = require('./server/backend');

if (require.main === module) {
  const port = process.env.PORT || 8080;
  backend.server.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

module.exports = backend;

