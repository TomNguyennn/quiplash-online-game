# Chat template

Run `npm install` and `npm start`, then open `http://localhost:8080` in two browser tabs. Enter a name and send a message to see it in both tabs. Set `PORT` to use another port.

`app.js` starts the Express and Socket.IO server in `server/backend.js`. It serves `public/index.html` and the browser code in `public/chat.js`. Messages are transient: they are not saved or shown to users who join later.
