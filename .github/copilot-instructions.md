# AI Fitness Tracker - Copilot Instructions

## Project Overview
AI-powered fitness tracking application with cloud-based AI, intelligent memory system, and full user data reasoning capabilities.

## Tech Stack
- **Backend:** Node.js + Express
- **Frontend:** Single-page app with vanilla JavaScript
- **Storage:** CSV files (data/) + JSON (knowledge/messages)
- **AI:** Multi-model support (OpenAI, Claude, Gemini)
- **Visualization:** Chart.js for graphs

## Key Features
- Dashboard with overview metrics
- AI coach with deep memory and full data access
- Workout tracking and logging
- Calorie and macro nutrition tracker
- BMI and body metrics calculator
- Progress charts and visualizations
- Goal setting and tracking
- User preferences management

## AI System Architecture

### Core Modules
1. **ai-provider.js** - Multi-model abstraction (OpenAI/Claude/Gemini)
2. **context-manager.js** - Loads ALL user data, builds AI context
3. **knowledge-base.js** - User goals, preferences, conversation memory
4. **data-service.js** - Single source of truth for CSV operations

### Memory System (3-Tier)
- **Short-term:** Last 50 messages in full detail
- **Long-term:** Semantic summaries of older conversations
- **Knowledge Base:** Goals, preferences, restrictions (persistent)

### User Data Access
AI has full reasoning over:
- Nutrition logs (calories, macros)
- Workout logs (exercises, sets, reps, PRs)
- Sleep tracking (duration, quality)
- Body metrics (weight, body fat)
- Health vitals (BP, heart rate)
- Focus/deep work tracking

### API Endpoints
- `GET /api/user/knowledge` - Get goals/preferences
- `POST /api/user/knowledge` - Update goals/preferences
- `POST /api/chat` - AI chat with full context
- `GET /api/user/export` - GDPR export
- `DELETE /api/user/delete` - GDPR deletion

## Model Switching
Set via environment variable:
```bash
AI_PROVIDER=openai  # or 'claude' or 'gemini'
OPENAI_API_KEY=your_key
ANTHROPIC_API_KEY=your_key
GEMINI_API_KEY=your_key
```

## Storage
- `data/*.csv` - User fitness data
- `data/user-knowledge.json` - Goals/preferences
- `data/conversation-messages.json` - Chat history

## Development Status
- [x] Created copilot-instructions.md
- [x] Built core server and data service
- [x] Built core components and UI
- [x] Implemented AI chat with OpenAI
- [x] Created AI provider abstraction layer
- [x] Built context manager for full data access
- [x] Built knowledge base for memory/goals
- [x] Added user profile management
- [x] Integrated new AI system into chat endpoint
- [x] Added goals/preferences UI in Settings
- [x] Documented system architecture
- [ ] Test with Claude and Gemini models
- [ ] Deploy to production
- [ ] Add real-time streaming (SSE)
- [ ] Multi-user authentication

## Key Design Principles
1. **Flexibility:** Switch AI models instantly
2. **Coherence:** Deep memory across all conversations
3. **Privacy:** Minimal storage, GDPR compliant
4. **Performance:** Smart caching, efficient context
5. **User Control:** Optional goals/preferences
