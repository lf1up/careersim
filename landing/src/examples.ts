export const personas = [
  {
    avatar: '/avatars/brenda-vance-hr-manager.png',
    name: 'Brenda Vance',
    role: 'HR manager · risk-averse',
    quote: '“Can you walk me through how you’d handle a teammate who consistently misses deadlines?”',
  },
  {
    avatar: '/avatars/david-miller-skeptical-veteran.png',
    name: 'David Miller',
    role: 'Senior analyst · skeptical veteran',
    quote: '“I’ve seen this before. What data supports the assumption that this scope is even feasible?”',
  },
  {
    avatar: '/avatars/sarah-jenkins-overwhelmed-project-manager.png',
    name: 'Sarah Jenkins',
    role: 'PM · overwhelmed, people-pleaser',
    quote:
      '“I know it’s a lot to ask, but could you possibly take this one off my plate? It would really help me out.”',
  },
  {
    avatar: '/avatars/marcus-whitfield-timeboxed-director.png',
    name: 'Marcus Whitfield',
    role: 'VP · time-boxed, skeptical of networking',
    quote: '“I’ve got about 15 minutes. What were you hoping to get out of this?”',
  },
  {
    avatar: '/avatars/vikram-shah-pipeline-recruiter.png',
    name: 'Vikram Shah',
    role: 'Recruiter · pipeline-pressured',
    quote: '“Comp is competitive — happy to discuss live! Can you do tomorrow at 3 for a quick 15-min call?”',
  },
  {
    avatar: '/avatars/chloe-davis-anxious-junior.png',
    name: 'Chloe Davis',
    role: 'Junior · eager, anxious to please',
    quote:
      '“Yes, absolutely! Sorry — just to be sure, you want me to take this all the way through to launch?”',
  },
];

const [brenda, david, sarah, marcus, vikram, chloe] = personas;

export const examples = [
  {
    name: 'Salary negotiation',
    person: brenda,
    role: 'HR manager',
    icon: 'coins-bold',
    description: 'Make a counteroffer and explain why the role calls for a higher salary.',
    prompt: 'This offer is at the top of our range. Why should we go higher?',
    reply: 'I’ll be leading two teams. Based on that scope, I’d like to discuss a base of $140,000.',
    scores: { Clarity: 86, Confidence: 78, Evidence: 91 },
    tip: 'You made a clear ask. Back it up with a market comparison.',
  },
  {
    name: 'Job interview',
    person: vikram,
    role: 'Recruiter',
    icon: 'briefcase-bold',
    description: 'Turn a tricky interview question into a specific story about your work.',
    prompt: 'Tell me about a time you had to change your plan just before a deadline.',
    reply:
      'A supplier pulled out, so I split the launch into two phases. We shipped the core features on time.',
    scores: { Clarity: 92, Confidence: 87, Evidence: 76 },
    tip: 'The outcome is clear. Explain how you chose which features to ship first.',
  },
  {
    name: 'Giving feedback',
    person: chloe,
    role: 'Junior colleague',
    icon: 'chats-circle-bold',
    description: 'Give a teammate honest feedback while keeping the conversation open.',
    prompt: 'I thought the draft was ready. Can you tell me what I missed?',
    reply:
      'The data looks good. I’d like you to lead with a recommendation so the team knows what to do next.',
    scores: { Clarity: 94, Confidence: 89, Evidence: 80 },
    tip: 'You offered a specific change. Ask how she would put it into her own words.',
  },
  {
    name: 'Pitching an idea',
    person: david,
    role: 'Senior analyst',
    icon: 'presentation-chart-bold',
    description: 'Defend a proposal when a skeptical stakeholder asks for proof.',
    prompt: 'What makes you think this new process is worth the disruption?',
    reply: 'The pilot saved our team six hours a week. I’d like to test it with one more team this month.',
    scores: { Clarity: 90, Confidence: 86, Evidence: 95 },
    tip: 'The pilot gives you a strong starting point. Mention the time it took to set up.',
  },
  {
    name: 'Networking',
    person: marcus,
    role: 'VP of engineering',
    icon: 'users-three-bold',
    description: 'Make the most of a short introduction to someone you want to learn from.',
    prompt: 'I have about fifteen minutes before my next call. What would you like to cover?',
    reply: 'I’m about to lead my first team. What helped you move from writing code to managing people?',
    scores: { Clarity: 96, Confidence: 82, Evidence: 79 },
    tip: 'Your question suits a short meeting. Add one challenge you’re facing right now.',
  },
  {
    name: 'Saying no',
    person: sarah,
    role: 'Project manager',
    icon: 'hand-palm-bold',
    description: 'Set a boundary and agree on priorities when another request lands.',
    prompt: 'We’re short on time. Could you finish this presentation by tomorrow?',
    reply: 'I can do that if we move the report to Friday. Which deadline matters more to the team?',
    scores: { Clarity: 95, Confidence: 90, Evidence: 85 },
    tip: 'You gave her a choice. Explain who depends on the report before she decides.',
  },
] as const;
