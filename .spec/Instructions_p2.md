### Overview

In Part 1 you designed and implemented a backend API. In this assignment you will build a real-time multiplayer web application that consumes that API. You will gain experience in:

- Building Vue-based user interfaces.
- Integrating a frontend with a cloud-hosted REST API.
- Managing application state across multiple connected clients.
- Using WebSockets for real-time communication.
- Deploying a full-stack application to the cloud.

The web application chosen for this assignment is the Quiplash game.

#### Quiplash Overview

In Quiplash, players have profiles with their usernames, games played and total score across all games they have played. They can create their own lists of “prompts” that are used when they play with others.

A game instance is a list of prompts that are shown sequentially to players. A player's score for a round depends on the number of votes received and the round number. A player’s total score is the sum of their scores across all rounds. After all prompts have been answered and voting has concluded, the player with the highest total score wins the game.

### Learning Objectives

The learning objectives for this assignment are:

- L1: Write an interactive web application using JS, Vue and NodeJS
- L2: Deploy a web application to Google Cloud.
- L3: Integrate a web application with external server-hosted APIs
- L4: Utilise sockets to enable communication between multiple clients and a server
- L5: Consume an AI service from Azure

It is assumed you are familiar with these technical concepts from lectures and the associated labs.

### Marking Scheme

There are two parts to the assignment in total: coding, personal reflection.

Marking for the coding part is based on demonstrating the defined tests are met. These tests are described further below.

|      Component      |               Description               | LOs            | Marks |
| :-----------------: | :-------------------------------------: | -------------- | :---: |
|    Server basics    |    Basic server build and deployment    | L2             |  10%  |
|       Test 1        |         Registration and Login          | L1, L3         |  15%  |
|       Test 2        |              Game Start Up              | L1, L3, L4     |  24%  |
|       Test 3        |               Game round                | L1, L3, L4, L5 |  30%  |
|       Test 4        |           9th player audience           | L1, L3, L4     |  3%   |
|       Test 5        |                 Prompts                 | L1, L3, L4     |  5%   |
|       Test 6        |                4 Players                | L1, L3, L4     |  3%   |
| Personal Reflection | A personal reflection on the assignment |                |  10%  |

### Starter Application

To get hold of the starter code to help you develop the application, you can clone the template application by running

```
git clone https://git.soton.ac.uk/comp3207/coursework1-2.git
```

This application works with Google App Engine. You can use `npm run gdeploy` to deploy to Google. The labs cover this in more detail. 

The starter code provides a basic client and display, static files, Express, Socket.IO and a simple chat implementation for messages between clients and the server.

### Key Game Concepts and Requirements

These are the functional requirements for your Quiplash implementation:

- **Players**: People playing the game who join at the start. There should be a minimum of 3 players and a maximum of 8 players
- **Audience**: People who are above the maximum number of players, or those who join after the game has started
- **Admin**: The first player will be the admin and is responsible for starting the game and advancing the game forwards
- **Rounds**: There will be 3 rounds of prompts and answers. The points for winning a round is worth more than the last (see below for the formula for calculating the points awarded).
- **Prompt collection**: All players and audience members can submit their own prompts for other players to answer. 
  - These get added to the API for use in later games and for use in the current game
  - A game should have 50% past prompts if available and 50% newly submitted prompts this game
  - A game should show at least one prompt that is retrieved from Azure AI
- **Answer submission**: Players, but not audience members, are given 1-2 prompts (shared with one other player) to answer in a funny or amusing way
- **Voting**: For each prompt in the round, all players and audience members will see the prompt and the two submitted answers and vote for the funniest.
  - People should not be able to vote on their own answers
- **Voting results**: After each prompt is voted on, the players who submitted each answer and the number of votes each achieved is displayed
  - The score each player gets is: round number * votes received * 100
- **Total scores**: After the results for each prompt is displayed, the current scores for all players is displayed
  - This is the cumulative score of all scores each player has received in each round played so far.

These are the additional **technical requirements** for your implementation:

- A VueJS and Javascript powered client display (e.g. from a mobile) for player specific input, interactions and output
- A VueJS and Javascript powered master display (e.g. from a projector/screen) to show information to all players
- A NodeJS and socket.io powered server able to be deployed on Google App Engine with socket.io to facilitate WebSocket communication
- Call Azure AI to generate several prompts to use in the game
- It must be possible to extract your application and run it with `npm start` and deploy it with `npm gdeploy` 
- **Important**: You must ensure you have followed the API specification in Part 1 exactly in terms of inputs and outputs - when we mark your submission, we will mark it against our own implementation of the API - if you have deviated from the API specification and we are unable to mark your coursework as a result, you may lose marks!
- **Important:** Additionally, you should not add any additional endpoints to the Part 1 API. Where you need to store additional state (e.g., current scores for all the players), then store it in the NodeJS powered server. You could technically store this additional state into the Azure CosmosDB but pedagogically, we want you to learn how to manage state on the web app you develop in this assignment.

#### Game Flow

The game flow as follows:

1. Players register/login.
2. First player becomes admin.
3. Players and audience submit prompts.
4. Admin starts game.
5. Round begins.
6. Players answer assigned prompts.
7. The game enters the voting phase.
8. Players and audience vote.
9. Results of voting displayed.
10. Scores displayed.
11. Repeat for another two rounds (so three in total).
12. Game ends.
13. Show winner.

### Testing

The functionality and correctness of your implementation will be validated by a test suite.

- The test suite (see accompanying Word document)
- We will provide you with an implementation of the Part 1 API that you can use in your testing. It will have some additional features to help you with the testing:
  - Use a browser to access the tester homepage [http://localhost:8181](http://localhost:8181/)
  - Click on a specific row to configure the user and prompt data for the relevant tests
  - Downloads for the tester can be found [here](https://git.soton.ac.uk/comp3207/coursework1-2/-/wikis/Backend-Test-server-executables#version-2026-10-21) Make sure you use the one dated 2026.

#### Verification of Testing Results

You will document how well your implementation passes the test cases by way of a report (see below). We will randomly select one test category and verify your reported result.

- If your reported result matches our findings, we will use the remainder of your report for marking.
- If it does not match, we will manually verify every test case and apply a 50% penalty to the resulting test marks

#### Design Decisions Not Explicitly Tested

How you handle these decisions is up to you. They will not be tested:

- Disconnect handling: a client browser gets disconnected
- Timeouts: the API called timeouts
- Players failing to respond: players don't answer the prompts in a timely manner
- Running out of prompts: there are no prompt left

### Test Report

You must document your testing using the report template provided alongside these instructions.

If you wish to use an editor/format other than Word then you must duplicate the report structure/layout to be the same as the template (it is not necessary to be identical - it must convey the same information in a clear manner)

### Demonstration of Cloud Deployment

To show that your app is running in the cloud. Please provide a short video (1 minute maximum) of your app running in a browser on the cloud. The recording should clearly show the URL. It should show you successfully registering a user and logging in a user to the Quiplash application. 

This should be a MP4 or MPG file.

### Personal Reflection

You must provide a short reflection (up to 200 words). The reflection should demonstrate what you learned whilst completing the coursework and how you approached the engineering challenges involved. You may wish to discuss:

- Technical concepts you learned or consolidated.
- Challenges encountered and how you overcame them.
- How your design evolved during development.
- The tools, techniques, or engineering practices you found useful.
- What you would do differently if you were to implement the system again.
- Areas where your solution was particularly successful.
- Areas where it could be improved.

The reflection should focus on **your own learning and development** rather than simply describing what you implemented.

Please submit this reflection as a md, txt or Ms Word file.

#### Marking Rubric (10 marks)

| Marks    | Criteria                                                     |
| -------- | ------------------------------------------------------------ |
| **0-2**  | Minimal reflection. Primarily describes what was built with little discussion of learning, challenges, or future improvements. |
| **3-5**  | Identifies some learning, challenges, or successes, but discussion is largely descriptive rather than reflective. Limited evidence of critical thinking about the development process. |
| **6-8**  | Demonstrates thoughtful reflection on technical learning, development decisions, challenges encountered, and lessons learned. Identifies meaningful improvements that could be made in future. |
| **9-10** | Provides clear and insightful reflection on the engineering process. Demonstrates critical evaluation of decisions, tools, techniques, and outcomes. Shows strong evidence of personal learning and identifies realistic future improvements. |

### Submission

You are required to submit four files:

1. part2.zip: This should be a zip file that contains the root of your project in a way that can be deployed to Google App Engine

   - The structure should match that of the template application including the use of environment variables

   - This should include app.yaml, app.js, package.json, package-lock.json, public, views and any other additional files you have added

   - Do not include node_modules as it is not needed and will not be used and will be overwritten

   - It must be possible to run 'npm start' to execute your application locally

   - It must be possible to run 'npm run gdeploy' to deploy to Google

2. A short video (1 minute max) showing your app running on Google App Engine. 

3. The test report

   - This should show how your submission handles the test cases outlined above. It will include any evidence that is required for the test cases. 

4. Your Personal Reflection

   

Please note that we will be marking based on your submitted.zip file and not your cloud deployment, so please make sure what you submit is what you want marked.

#### Cloud Deployments

You can safely shut down both your Google and Microsoft cloud services once you have recorded your video submission. They are not needed for the marking of this coursework.

We will deploy your Google container ourselves for marking, so do not leave your Google application active to avoid accruing any charges.

We will mark against our own implementation of the API, so do not leave your Azure application or database active to avoid accruing any charges. However, this means you must have followed the Part 1 API specification exactly in terms of inputs and outputs.

### Submission Checklist

Before submitting, you should check that:

- [x ] The app runs using npm start
- [ x] The app has been deployed successfully using `npm run gdeploy`
- [x ] The game supports 3 - 8 players
- [x ] The game supports audience members
- [x] It integrates with the Part 1 API using the Part 1 specification
- [x] Use Socket.io for gameplay communication
- [x] Provides a player client and a display client
- [x] The game supports 3 rounds
- [x] The game prevents players voting for their own answers
- [x] Include test evidence report
- [x] Include personal reflection
- [x] Include code

### FAQ and Clarifications

* **How do I refer to the backend APIs in my code?**

In the javascript, you can use the variable `BACKEND_ENDPOINT` to refer to the api see app.js. Set the `BACKEND` environmental variable in the .env file if you want to specify your cloud API. Also set the azure AI details in the .env file .

- **How do we determine if players answer 1 or 2 prompts per round?**

It will depend on how many players are in the game. To make the game fair the players should all answer the same number of prompts per round . If you have an even number of players then each player will answer 1 prompt, so you will have N/2 prompts. If you have an odd number of players then if you paired them up you would have 1 player left. So to fix that each player should be paired up with 2 different people and answer 2 prompts. You will need N prompts.

- **Can players submit a prompt at any time, or only during the "prompt suggestion" phase?**

Players can submit prompts anytime the game is running. At the start of the game, before the first round, each player should submit at least one prompt.

- **How do I configure and use Azure AI?**

We provide a Lab that details the steps for configuring Azure AI and some sample Python code showing how to call it. You will need to write code to do the same but in Javascript for this assignment.

- **When should I retrieve some prompts to use from AI?**

Whenever you want although it may be easier to get some when the game starts. Make sure that at least one of the retrieved AI prompts is shown at some point during the three game rounds.

- **Can a player answer a prompt they submitted?**

Yes, they can.

- **How do I ensure I have a 50/50 split if you have run out of API prompts or game prompts.**

You can assume that there will be enough prompts when we test for a 50/50 split.

- **How do I ensure I have a 50/50 split if the game has an odd number of prompts per round**

If you have an odd number of prompts per found then favour game prompts over API prompts. Note that there is no test case for this.

- **What do I do if I run out of prompts**

For the coursework marking you can assume you have enough prompts. Its up to you as the implementer of the game how you deal with this situation. It would be ok to reuse prompts or call the Azure AI service to generate some more.

- **Do players vote on their own answers?**

Players should only vote on answers they were not involved in.

- **Is the admin considered a player?**

The admin is considered a normal player. They submit answers and vote in the same way as other players do. The only difference is that the admin has the responsibility of advancing the game through the different states and rounds.

- **Should the admin be prevented from advancing the game if someone has not answered or voted?**

We don't test for this in the coursework so you can assume that everyone is keen to play the game. If you wish to handle this situation then its up to you as the implementer of the game how to handle this situation

- **Can I create my own messages between the client and server?**

It is up to you how you design the messaging and state. The only fixed aspect is the backend API (ie the API to coursework 1 part 1).

- **What URL should be displayed in the application?**

You can hardcode this or make it a configuration parameter if you wish.

- **What should I do if a client disconnects?**

This is not covered in the test cases for the coursework, so you can assume that no client disconnects. If you wish to handle disconnects then it is up to you as the implementer to decide the behaviour.

### Suggested Implementation OPTIONAL

The sections below describe one possible implementation strategy. You do not need to follow this design exactly. You are free to use alternative approaches and designs provided that your solution satisfies the requirements and passes the marking tests

#### Server Basics

For the first stage, we will need to get a NodeJS server running on Google App Engine to maintain the server state, using Websockets to communicate with connected clients.

- Download the template application and test running it both locally and remotely
- Update the server with state to hold connected clients, a list of players, a list of audience members
- Add functions, similar to the wrapper in the first part, to call the Azure functions with appropriate parameters
  - You will need to find an appropriate way to call your web-based function APIs from within NodeJS
- Deploy the server to the cloud

#### Interactive Client Basics

- Get to grips with the VueJS application (both client and display) provided in the template application
- Create clientside state holders in the client
  - We suggest at least a game state and player state and list of players
- Create functions to send messages to the server through socket.emi
  - Make use of the ability socket.emit to send both an event name and a payload
  - register: Register to the system with a username and password
  - login: Login and join the game with a username and password
  - prompt: Submit a new prompt
  - answer: Submit an answer to a prompt
  - vote: Submit a vote for an answer to the prompt
  - advance/next: Allow the person who started the game to advance the game to the next state
- Create a function to handle receiving a message and updating the local state variables
- Create a username and password prompt which can be used for signing up and logging in and is displayed when no game state is present
- Create a button to advance the game which sends the advance/next message
- Create a login and signup button which sends appropriate username and password data

#### Building State on the Server

##### Incoming Events

- Create appropriate socket.on listeners for the events expected to be sent from the client (register, login, prompt, answer, vote, next)
- Create initially empty (for now) handling functions to be called by those listeners (e.g. handleRegister, handleLogin, handlePrompt, handleAnswer, handleVote, handleNext)
- Create a function to handle errors and send back an error message

##### Logging in and Registering

- Complete the login and register functions by calling your API functions
  - On successful login and registration, update the state back to the client and add them as a player to the game
  - If more than 8 people join, they should be added to the audience
  - The audience can suggest prompts and vote on answers, but will not be given prompts to answer

##### Holding Game State

- Create variables to hold local state information
  - We suggest including a state number, a state object, a list of players, list of audience members, active prompts, answers received, votes received, the current prompt (when cycling through prompts for voting), round scores and total scores
  - You will also want to have a player state per player
- Use the game state variable to represent what's currently happening in the game
  1. Joining: waiting for players
  2. Prompts: players, audience suggest prompts while you also retrieve several from Azure AI (these will be then used as prompts combined with random prompts from the API)
  3. Answers: players give answers to prompts (2 players to 1 prompt. Players will either get 1 prompt or 2 prompts in a round depending on number of players)
  4. Voting: players and audience vote on answers to each prompt (cycle through all prompts in the round)
  5. Results: voting results (show votes and points for this prompt)
  6. Scores: total scores (tally up total overall scores)
  7. Game Over: end of game (show final scores)

##### Relaying Game State

- Create a function to update a given player with the current game state and any player specific data (updatePlayer)
  - You will want to construct a JSON object and send it to that player via their socket
  - We suggest sending the game state, player state for that player and list of players
- Create a function to update all connections with the current game state (updateAll)
  - This can loop through all the players and call the above

##### Manipulating Game State

- Create initially empty functions (for now) to handle the start of each game state and the end of each game state
  - For example, startPrompts, endPrompts, startAnswers, endAnswers, startVotes, endVotes etc.
- Create a function to advance the game state and handle transitions and call the appropriate start and end of state functions
- Call the advance function when the next button is clicked

##### Gathering Azure AI prompts

* Create a function that calls Azure AI to gather several prompts to be used in the game
  * Think of a suitable prompt to use when calling Azure AI such that it generates several good prompts you can use in the game
* Merge these Azure AI generated prompts into the game state

#### Building the Game

- Update the end of players joining transition to start the game
  - Create a function to start a game which should initialise all players
  - This might also be a good point to call your function that gets Azure AI prompts to initialise the game state with several good prompts you can use
- Update the function for receiving a prompt
  - This should store the prompt locally and advance the player state
- Update the function to handle the end of the prompts submission transition
  - This should store a local list of all prompts added so they can be used this game
  - Prompts should be submitted to the API for usage in later games
  - Prompts can be submitted by players and audience members anytime the game is running
- Update the function to handle starting the answers transition
  - This should take 50% of the prompts from the API (if the API is not empty) and 50% from prompts entered by players/audience for this game
  - Assign prompts to players (prompts are shared between 2 players only. Players will get either 1 or 2 prompts in a round depending on number of players)
- Update the function to handle receiving an answer
  - If two prompts are required and one is complete, advance to the next prompt
  - If only one prompt is required or both are complete, advance the player state
- Update the functions to handle receiving a vote
  - Once a vote is cast, advance the player state
  - If all votes are cast, advance to the next prompt and answers
- Update the function to handle the end of voting
  - Set round scores (but do not yet update total scores) for players to be round_number * votes * 100
  - Advance to the next prompt to vote on answers if any remain in this round
  - Advance to scoring if no more prompts
- Update the function to handle end of round scores transition
  - Add round scores to player total scores
- Update the function to handle end of total scores transition
  - If no more rounds to come, set the game state to end of game

#### Make the Interactive Client Work

In your Javascript interactive client, by reading the local state, create appropriate interfaces, templates, functions and buttons for:

- Waiting for players
- Suggest a prompt
  - Awaiting input
  - Prompt submitted
- Answer a prompt
  - Awaiting input
  - Answer submitted
  - In the audience (cannot answer)
- Voting
  - Choose an answer
  - Answer chosen
  - Unable to vote (if it's your own answer to a prompt)
- Waiting screen (when in any other state)

#### Make the Display Client Work

The display client is what will be shown on the projector or main screen, separate to the individual clients, and shows a general state for all players to watch (like on Jackbox). The display client is found at /display. The display client should not need to be logged in.

In your Javascript display client, by reading the local state, create appropriate templates for

- Waiting for players
  - Showing the players that have joined so far, and provide the URL to join the game.
- Prompt suggestion
  - Showing how many prompts have been suggested and by who
- Answers being received
  - Showing which players have answered and who is being waited on
- Voting in progress (per prompt)
  - Show the prompt and the answers (but not who they were by)
- Voting results
  - Show the prompt, the answers, who wrote both answers, and the points the answers received
- Scores
  - Show the current status of the overall leaderboard
- Game over
  - Show the final state of the leaderboard and the overall podium



