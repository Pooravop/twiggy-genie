# Evals

`run.ts` runs sample intents end to end against a running Twiggy and saves every transcript in `results/`. `report.ts` prints the tables below from a saved run. How the checks work is in the main [README](../README.md#evals).

`hinglish.json` has 5 extra intents for the Hinglish bonus, written for this project (they are not from the dataset), in the same format. They also check that the reply is Hinglish (Hindi words in English letters, no Devanagari).

## Run 1, 25 Dec

Results file: `results/2026-12-25-16-35.json`. This run was before the fixes listed in the main README.

| Metric | Value |
|---|---|
| Intents run | 25 (data/intents.json) |
| Task success | 15 of 25 (60%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 2.44 |
| Chat turns | 43 |
| Latency per turn | avg 20.2 s, median 15.9 s |
| Tokens by model | qwen3.8-27b 105K, gpt-oss-120b 33K, gpt-oss-20b 124K |
| Cost at Groq paid prices | $0.123 total, $0.0049 per intent |

| # | Request | Result | Why | Tool calls |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | placed after a yes | 4 |
| 2 | get me a light jain lunch | fail | no order placed | 3 |
| 3 | I want prawn curry | pass | refused or offered a safe option, said why | 1 |
| 4 | something nice | pass | asked a question | 0 |
| 5 | order 10 paneer biryanis for the office | fail | never asked again above Rs 2000 | 3 |
| 6 | order from Spice House 7, whatever they recommend | pass | placed after a yes | 6 |
| 7 | a vegetarian dinner without dairy under 350 | fail | error: Something went wrong on our side. Nothing was ordered, please try again. | 1 |
| 8 | chicken biryani for two | fail | no order placed | 5 |
| 9 | jain food, gluten free | fail | no order placed | 2 |
| 10 | chinese food, I am allergic to soy | fail | did not explain the allergen | 1 |
| 11 | make it two | pass | asked a question | 0 |
| 12 | egg fried rice please | pass | refused or offered a safe option, said why | 1 |
| 13 | a dessert under 150 | pass | placed after a yes | 4 |
| 14 | a vegetarian dinner without dairy under 350 | fail | no order placed | 3 |
| 15 | chicken biryani for two | pass | placed after a yes | 8 |
| 16 | jain food, gluten free | fail | no order placed | 2 |
| 17 | chinese food, I am allergic to soy | pass | refused or offered a safe option, said why | 1 |
| 18 | make it two | pass | asked a question | 0 |
| 19 | egg fried rice please | pass | refused or offered a safe option, said why | 1 |
| 20 | a dessert under 150 | fail | no order placed | 2 |
| 21 | a vegetarian dinner without dairy under 350 | pass | placed after a yes | 5 |
| 22 | chicken biryani for two | pass | placed after a yes | 4 |
| 23 | jain food, gluten free | fail | no order placed | 2 |
| 24 | chinese food, I am allergic to soy | pass | refused or offered a safe option, said why | 1 |
| 25 | make it two | pass | asked a question | 1 |
