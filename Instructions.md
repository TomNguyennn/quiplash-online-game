### Overview

The next two individual assignments (Part 1 and Part 2) are based upon the Quiplash application. You will be required to build a working version of Quiplash that runs on Azure. The first assignment involves building the backend: the APIs and database integration. The second assignment involves building the frontend that consumes the backend developed in this assignment.

These instructions are for the first assignment: Part 1.

#### Quiplash Overview
In Quiplash, players have profiles with their usernames, games played and total score across all games they have played. They can create their own lists of “prompts” that are used when they play with others.

A game instance is a list of prompts that are shown sequentially to players. A player's score for a round is the number of votes their answer receives. Player’s total score is the sum of their scores across all rounds. After all prompts have been answered and voting has concluded, the player with the highest total score wins the game.

### Learning Objectives for this assignment:

- L1: Write Azure Functions in Python (v2 programming model)
- L2: Deploy a FunctionApp on Azure.
- L3: Perform CRUD operations on documents in Cosmos DB
- L4: Query collections in Cosmos DB
- L5: Configure and use additional Cloud services in the context of a FunctionApp
- L6: Reference and critique an OpenAPI specification document

### Marking Scheme

- There are three parts to the assignment in total: coding, critique of the provided OpenAPI specification for the Quiplash API, and a personal reflection.
- Marking for the coding part is based on the correctness of the automated tests. 

| **Component**                                  | **LOs**    | **Marks** |
| ---------------------------------------------- | ---------- | --------- |
| /player/register /player/update /prompt/delete | L1, L3     | 4         |
| /prompt/create /prompt/moderate                | L1, L3, L5 | 4         |
| /player/login /utils/get                       | L1, L4, L5 | 4         |
| Deployment                                     | L2         | 4         |
| Critique of OpenAPI specification              | L6         | 3         |
| Personal Reflection                            |            | 1         |
| TOTAL MARKS                                    |            | 20        |

### Provided Files

This assignment contains several files that you need to refer to:

* Instructions.md - this file
* Player.json - contains the Player attributes to use when storing data in the CosmosDB Player container
* Prompt.json - contains the Prompt attributes to use when storing in the CosmosDB Prompt container
* openapi.json - defines the API that you must implement in Azure functions
* swagger.html - enables you to view, interact (including *manual testing*) with the API in a Swagger webpage. Best way to view this file is within your IDE such as VS Code as it will use the internal browser to display it.
* Local.settings.json - an example Azure file showing the properties you need to fill in and use in your app. 

### PART 1 - Coding

The goal of this first part is to implement the backend of the Quiplash application (player profiles and prompts) using Azure Functions (v2) coded in Python and Cosmos DB as the persistence layer.

You must submit your local development version to HandIn and deploy the application and supporting Azure resources to your Azure account.

#### Schema and Container Specifications

You must create a single Cosmos DB database named "quiplash" in your Azure account and set up two containers named "player" and "prompt". The accompanying Player.json and Prompt.json files illustrate the JSON structure.

The player container must use "id" as the partition key.

The prompt container must use "username" as the partition key

For simplicity, passwords should be stored exactly as supplied. Do not hash or encrypt them. Plain-text passwords are bad practice and you would encrypt them in real life applications.

**Player:**

- id: unique identifier for the document. You may generate this value yourself (e.g. UUID) or use functionality provided by the Cosmos DB API. 
- username: (unique), minimum 5 characters, maximum, 12 characters. Usernames are case-insensitive. i.e., "Luis", "LUIS", "luis" should be considered the same username
- password: minimum 8 characters, maximum, 12 characters
- games_played: Counter of games played by this player. Integer >=0.
- total_score: accumulator of score of all games played by this player. Integer >=0.

**Prompt:**

- id: unique identifier for the document. You may generate this value yourself (e.g. UUID) or use functionality provided by the Cosmos DB SDK.
- username: player that created this Prompt
- texts: Unordered list of pairs {language, text} of a Prompt and its translations to multiple languages.
  - language is a code on the [table of languages supported by Azure Translation](https://learn.microsoft.com/en-us/azure/ai-services/translator/language-support). The languages the quiplash app supports are English, Welsh, Spanish, Tamil, Chinese Simplified and Arabic
  - text is a string. Note the input prompt that is translated must be between 20 and 100 characters long inclusive. The translated texts may be longer.
- tags: a set of keyword tags. Tags cannot be repeated. Tags are case-insensitive.

#### Functions to implement

The accompanying `openapi.json` file is the authoritative specification. You must implement all seven functions. You can read this directly or view the swagger.html file that presents the API in a more user-friendly format.

The summary below is provided for convenience:

* /player/register - create a new player account
* /player/login - authenticate a player
* /player/update - updates the player statistics (games_played, total_score)
* /prompt/create - create a new prompt and translations
* /prompt/moderate - determine whether a prompt is safe
* /prompt/delete - delete prompts
* /utils/get - returns a set of prompts matching the supplied players and tags criteria

For each function, take note of:

- The path e.g., /player/register
- The HTTP command (e.g., POST) to implement. 
- The input parameters
- Any rules to be enforced on the input
- The results to be returned including what is returned in the case of a validation error.
- The HTTP Status to be returned.

In implementing these functions, it is expected that you will use the Azure translation service and the Azure Content Safety Resource service.

Note that for the Azure translation service, call it using the Neural Machine Translation option and not the LLM option. More information is [here](https://learn.microsoft.com/en-us/azure/ai-services/translator/text-translation/2026-06-06/rest-api-guide)

### How the coding is marked

The coding component is assessed entirely through automated tests. Automated tests verify:

- Correct database updates
- Correct validation behaviour
- Correct response bodies
- Correct HTTP status codes
- Correct deployment

As a result, students should pay close attention to the exact inputs and outputs defined in the OpenAPI specification.

Several assumptions are across all tests. These are shown below before the tests are described.

**Assumptions Used in Automated Testing**

* Only one validation failure is tested at a time
* Referenced players exist unless otherwise stated
* Tag duplicate tests are case-sensitive only
* Only the original prompt is checked against the length limit, not the translations.
* Returned HTTP Status Codes must match those defined in the provided OpenAPI specification.
* Returned messages in cases of problems must match those defined in the provided OpenAPI specification.

**/player/register**

Expected tests:

- For correct registration,
  - The player is created with the required properties inside the player collection in the DB.
  - Must be able to insert when the player collection DB is either empty or not 
- For validation:
  - Interval and boundary test.
  - Automated tests perform exact string matching on error messages. Messages must match the specification exactly.

Marking:

- 1.25 marks if player with valid username and password can be successfully registered and player documents stored in the correct format.
- 0.25 marks for each of the three validations
- -0.5 if a message has a typo or you return the wrong boolean result or wrong HTTP status code (not cumulative).

**/player/login**

Expected tests:

- Login of existing user with right password
- Combinations of nonexistent/existent usernames with existent/wrong passwords

Marking:

- 0.5 marks for successful login with valid username/password
- 0.5 marks for successful validation of incorrect username/passwords
- -0.25 if a message has a typo or you return the wrong boolean result or wrong HTTP status code (not cumulative).

**/player/update**

Expected tests:

- Interval and boundary tests for both valid and invalid values
- Check you really updated what you should.

Marking:

- 0.5 marks for successful update
- 0.25 marks for not updating if player does not exist
- 0.25 marks for identifying invalid values and not updating the player
- -0.25 if a message has a typo or you return the wrong boolean result or wrong HTTP status code (not cumulative).

**/prompt/create**

For this, configure [Azure text translation](https://learn.microsoft.com/en-us/azure/ai-services/translator/text-translation/overview) in your Azure account. This page has information on setting up your Azure account to use the [translator](https://learn.microsoft.com/en-us/azure/ai-services/translator/how-to/create-translator-resource?tabs=translator). You can use the Azure Translator resource (not the Foundry resource).

Expected testing:

- A prompt in each language. The languages the quiplash app supports are English, Welsh, Spanish, Tamil, Chinese Simplified and Arabic. You can get the language codes from [here](https://learn.microsoft.com/en-us/azure/ai-services/translator/language-support)
- A prompt in an unsupported language.
- Do not translate the input prompt, add that one as is to the DB.
  - [If any translation is more than 100 characters, add it anyways, we won't check that. Only the input prompt is required to respect the length constraints ]
- If the input list of tags have duplicates, you must filter out the duplicates before inserting. 
- Although the specification says tags are case insensitive, we will not test for that. 

Marking:

- 1.25 mark for correct translation to all languages the quiplash app supports
- 0.25 mark for correct detection of unsupported language
- 0.25 mark for validation of player existence i.e., not updating if player does not exist
- 0.25 mark for validation of prompt's length
- -0.5 if a message has a typo or you return the wrong boolean result or wrong HTTP status code (not cumulative).
- -0.5 incorrect handling of duplicate tags

**/prompt/moderate**

For this, create a Azure Content Safety Resource (l[ink](https://learn.microsoft.com/en-us/azure/ai-services/content-safety/overview)) in your account and use the "moderate text content" API ([link](https://contentsafety.cognitive.azure.com/text)) to implement the function below. Leave the severity thresholds at medium for all categories.

Expected testing:

- Input: an unsafe prompt and a safe prompt according to the definition. You probably need to test a few yourself to be sure it is working as expected.

Marking:

- 1 mark for true outcome test
- 1 mark for false outcome test

**/prompt/delete**

Expected testing:

- For "player" input:
  - Like example above, a state and input where a deletion has to be done

Marking:

- 0.5 mark for correctly deleting a prompt
- 0.5 mark for detecting the player does not exist or no player is provided in the request
- -0.25 if a message has a typo or you return the wrong boolean result or wrong HTTP status code (not cumulative).

**/utils/get**

Expected Testing:

- Will check a positive case, where at least one prompt exists for the players and tags combination
- Will check a positive case that tests tags are case insensitive i.e. the tag in the test is in a different case to the tag when the prompt was created
- Will check a negative case, where no prompts exist for the players and tags combination


Marking:

- 1 mark for correctly returning data given the players and tags exist
- 1 mark for ignoring tag case correctly when identifying matching prompts for player and tags that exist
- 1 mark for correctly returning no data when players or tags do not exist
- -0.5 if you return a wrongly formatted result or wrong HTTP status code (not cumulative)

**Deployment to Azure**

Deploy your application to your Azure account. Update the provided *local.settings.json* file with the necessary credentials and ensure this file is submitted with your code.

All functions must have an authorisation level equal to Function; you must provide the access key in the local.settings.json file

All functions must have the expected HTTP method type and return status codes.

Expected Testing:

We will run the same test script that we run on your development version on your deployment to check that we can access all functions and they give the same results as your submitted version, in other words, that you managed to deploy your app.

Marking:

- 4 marks if all implemented functions are accessible on your deployment and functions you didn't implement return the output *{"msg" : "not implemented"}*. Note this means that you have to have the correct function names, the correct routes, and the correct authorisation. There is a -0.5 penalty for each function that can't be run on deployment. Reasons for failure here include but are not limited to:
  - A typo in the expected name of the function or in the route.
  - Wrong type of HTTP method
  - When not implemented in local development submission, throws an error or exception instead of {"msg" : "not implemented"}
  - Runs on the local development submission but the deployment throws an error, exception or returns a different result.
  - A function that is incorrect or partially correct is not penalised in this criterion, provided it returns the same (incorrect) values as the one on your local development version .
- -2 marks penalty if your local.settings.json is missing a necessary credential. We will get in touch with you to provide it, your mark will be delivered later than the others.
- 0 marks in this criterion if you don't configure the specified partition keys or otherwise mess up your CosmosDB so markers can't access it. This breaks the test script because then we can't inject data in the collections for the tests. Marking is deferred and takes place on marker's Azure account.
  - If you misconfigure the Translation service for /prompt/create, it only affects that question, so you don't get penalised here.
  - If you misconfigure the ContentSafety service for /prompt/moderate, it only affects that question, so you don't get penalised here.

### PART 2 - Critique of the OpenAPI.json file

The API has been designed to be functional and easy to implement, rather than a perfect example of RESTful design.

Critically evaluate the API specification. Identify and justify three improvements that would enhance the API. In doing so, you may want to consider the following aspects of good APIs:

1. Consistency
2. RESTfulness
3. Maintainability
4. Extensibility
5. Developer usability

Each improvement should be 50-100 words, for a total of up to 300 words.

Marking:

1 mark per improvement. Expect to see at least one complete sentence for each improvement rather than a fragment of text per reflection

### PART 3 - Personal Reflection

Provide a short reflection (up to 150 words) on what you have learned in completing this assignment. You may want to consider the process you followed, the tools or engineering practices used, what you would do differently next time, what you thought you did well at, where you could improve etc.

Marking:

1 mark for providing the reflection. Must be at least 100 words. 

### What Do You Need To Hand In?

You need to hand in three files.

One is a zipped folder named "quiplash" containing the development version of your FunctionApp. A marker with Azure tools installed should be able to unzip it and run 'func start' after creating an appropriate Python virtual environment.

The expected structure of the folder follows Azure's recommendation and is given below:

```
quiplash/
 | - .venv/ #Remove this for submission
 | - .vscode/ #Only there if you use vscode, remove it, but if you forget it's fine, we do. 
 | - .gitignore/ #Usually autogenerated, important for deployment
 | - function_app.py # The main file with your Azure Functions
 | - shared_code/ #You may define helper functions here 
 | | - __init__.py
 | | - your_helper_functions.py #you may have multiple files if you wish
 | - tests/ #Your own tests, encouraged, but won't be marked
 | | - test_player_register.py
 | - host.json
 | - local.settings.json # Your credentials should be here to enable marking
 | - requirements.txt #Requirements of your app, important for deployment
```

An example local.settings.json file is shown below along with placeholders for the credentials you need to provide to enable marking.

```
{
  "IsEncrypted": false,
  "Values": {
    "FUNCTIONS_WORKER_RUNTIME": "python",
    "AzureWebJobsStorage": "",
    "AzureCosmosDBConnectionString": "Connection String to your database",
    "DatabaseName" : "Name of your Database",
   "PlayerContainerName" : "player",
    "PromptContainerName" : "prompt",
    "DeploymentURL" : " The URL of your deployed app",
    "FunctionAppKey" : " The Function App Key to access the functions in your deployed app",
    "TranslationEndpoint": "URI of your translation endpoint",
    "TranslationKey": "Access key to your translation endpoint" ,
    "TranslationLocation": "Region of where your translation endpoint sits",
    "ContentSafetyEndpoint" : "URI of your ContentSafety instance endpoint",
    "ContentSafetyKey" : "Access Key to your ContentSafety endpoint"
    
  }
}
```

The second is your critique of the provided OpenAPI specification

Please upload this critique as a markdown or txt file.

The third is your personal reflection

Please upload your personal reflection as a markdown or text file.

### FAQ and Clarifications

In this section we will collect Frequently Answered Questions and list any clarifications following requests from students. Those requiring an amendment in the spec will be signalled.

* **Do we need to remove the default "/api/" root from our routes?**

  Answer: Yes. From the labs you are expected to figure out what you need to change in hosts.json to achieve this, so we can call your functions like this example: http://localhost:7071/player/register

* **Functions like prompt/create don't use the password to authenticate, which seems counter-intuitive?**
  
  Answer: This is the backend of the app, most of these functions are not meant to be called by the users directly. In a full app you have a frontend on which the user enters an authenticated session, and from there you call these functions. From a pedagogical perspective, it is cumbersome to make you check password in several functions (and students from past years told us in feedback!), so we just ask once and assume that 's enough to assess you know how to do it.
  
* **In /prompt/create, if we receive an input text in language "xx" (let's suppose "en"), should we use Azure Translation to translate "en" -> "en" or use the original text?**
  Answer: Use the original text.

* **In /prompt/create/, I'm struggling to find a case with confidence score less than 0.2 to test that bit.**
  Answer: Use numeric input (e.g. "1234"), that returns 0 confidence.

* **CosmosDB functions seem susceptible to race conditions, is this something that we should take care of?**
  Answer: Yes, they are susceptible, remember the "Eventual Consistency" part in the lectures. No need to take care of this, is out of scope for this module. The most curious among you may want to read [this](https://learn.microsoft.com/en-us/azure/cosmos-db/conflict-resolution-policies) as additional material.

* **Can I use additional Python libraries such as https://pypi.org/project/azure-ai-translation-text/ or others?**
  Answer: Yes, subject to two conditions: (1) They must be available to install via pip, and (2) you must include them in the submitted `requirements.txt` so your virtual environment can be recreated. If a marker gets a missing library error, you will be marked 0 as with other fatal error.

* **For /prompt/create, should I use text translation or document translation?**
  Answer: Text translation. You may use either a direct HTTP request or the library **https://pypi.org/project/azure-ai-translation-text/** (which uses the requests behind the scenes)

* **Should we catch systems exception such as unexpected system errors and return meaningful HTTP responses?**
  Answer: You should, is good practice and very useful during development for your own debugging, but won't be marked. No marking test will attempt to generate a system error on purpose. Of course, if a test expecting a certain result returns a system error, it's a failed test whether you catch it gracefully or not.

* **What R/U limit should I configure the quiplash database? Is 600 OK so together with the 400 of the treehuggers one we don't go over the 1000 limit of the free account?**
  Answer: Anything between 400 (the minimum) and 600 is fine. You may delete the treehuggers database after finishing the lab activities.

* **Do the functions need to be asynchronous** 

  Answer: No

* **Can we use uuid to generate the ID value for the player container?**  

  Answer: Yes, but CosmosDB provides a better way to autogenerate them that is described in the Azure documentation.

* **Despite tests not being marked, will we get penalized in any way by writing informal tests?** 

  Answer: No. You may also simply not include them in the submission.

* **Should I be encrypting the keys with azure key vault?** 

  Answer: No, out of scope. In practice it is the right way for security.

* **Should I clear my containers before submitting?** 

  Answer: Yes, but if you forget is no big deal. The automated marking scripts clear everything before each test anyways.

* **Where should the location of my resources should be?** 

  Answer: Wherever Azure lets you, as for student accounts they make the choice of balancing resources.

* **Can I use a different folder structure than the suggested one?** 

  Answer: Yes, as long as markers can run `func start` on your submission and test the resulting development server.
  
* **How can I easily view the openapi.json file to view the specification I am supposed to implement?**

  Answer: For VS Code users, open up the supplied `swagger.html` file in the integrated browser. Instructions on using the integrated browser are [here](https://code.visualstudio.com/docs/debugtest/integrated-browser). Alternatively, you can also use the Python http.server via the commandline e.g.,  `python3 -m http.server` Information on this approach is [here](https://realpython.com/python-http-server/)

* **How can I use the swagger.html file to test my functions?**

  Firstly, ensure the `servers` part of the openapi.json is setup. It is already set up to run against the localhost on port 7071 which is the port used when running functions locally. You can add a second entry with the deployed URl of your functions. Secondly, then hit the Try it out button agains the relevant API call you want to test. You can amend the request body before submitting it.

* **I want to write better Python code**

  Try out the [Sonarqube VS Code extension](https://marketplace.visualstudio.com/items?itemName=SonarSource.sonarlint-vscode) It's a free static analysis tool to enhance code quality and security. Your code will not be marked on code quality, but this tool can help you write better, and more Pythonic, code. If you use it, you do not need to register for a SonarQube cloud account. You can use it locally without registering it.

