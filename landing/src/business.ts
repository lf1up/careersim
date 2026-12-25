import { personas } from './examples';

const [, david, sarah, marcus] = personas;
export const sessions = [
  {
    name: 'Refund request',
    person: sarah,
    role: 'Customer',
    rep: 'Support rep',
    team: 'Support',
    topic: 'Refund requests',
    icon: 'message-processing',
    description: 'Defuse a tense refund request and give the customer a clear next step.',
    prompt: 'I’ve waited two weeks for my refund. Where is it?',
    reply: 'I’m sorry for the delay. I’ll check the transfer now and email you an update.',
    checks: ['Acknowledge the delay', 'Explain the next step', 'Set a follow-up time'],
    tip: 'I’ll email you by 3 pm today.',
    strengths: 'Reps acknowledged the delay and explained what they would check.',
    practice: 'Give the customer a specific time for the next update.',
  },
  {
    name: 'Price objection',
    person: marcus,
    role: 'Buyer',
    rep: 'Sales rep',
    team: 'Sales',
    topic: 'Price objections',
    icon: 'coin',
    description: 'Find out what matters to a buyer before offering a discount.',
    prompt: 'Your quote is 20% higher. Why should we pay more?',
    reply: 'That’s a big gap. Our price includes setup and a year of support.',
    checks: ['Recognize the price gap', 'Explain what’s included', 'Ask about priorities'],
    tip: 'What matters most to your team?',
    strengths: 'Reps acknowledged the price gap and explained the extra services.',
    practice: 'Find out which services matter before making a case for the price.',
  },
  {
    name: 'Account access',
    person: david,
    role: 'Customer',
    rep: 'New hire',
    team: 'Onboarding',
    topic: 'Account access',
    icon: 'users',
    description: 'Help new hires handle a sensitive request and know when to escalate.',
    prompt: 'Our admin left. Can you make me the new admin?',
    reply: 'I can help. First I’ll need to verify who owns the account.',
    checks: ['Offer assistance', 'Check account ownership', 'Explain the escalation'],
    tip: 'I’ll ask our access team to review it.',
    strengths: 'New hires offered help and checked ownership before changing access.',
    practice: 'Tell customers who will review their request after verification.',
  },
] as const;

export const pilot = [
  {
    icon: 'message-processing',
    name: 'Pick a conversation',
    body: 'Choose a real ticket or sales objection. We agree on what a good response sounds like.',
  },
  {
    icon: 'users',
    name: 'Practice with AI customers',
    body: 'We build a custom scenario and personas. Each rep gets feedback against your criteria.',
  },
  {
    icon: 'chart-bar',
    name: 'Review progress together',
    body: 'We meet weekly with your team lead. You get completion data, score changes and notes.',
  },
] as const;

export const questions = [
  [
    'What do we need to get started?',
    'Bring one conversation your team finds tricky and an example of a good response. A redacted ticket, a sales script or a short description is enough for the first call.',
  ],
  [
    'How soon can we start?',
    'A pilot usually takes a few weeks. After the discovery call, we’ll agree on the scenarios, participants and timeline with your team lead.',
  ],
  [
    'How is the pilot priced?',
    'We quote each pilot after discussing your team size, scenarios and any integrations. You can review the scope and price before deciding whether to proceed.',
  ],
  [
    'How do you handle our data?',
    'Your tickets, documents and playbooks stay in a dedicated workspace for your team. We don’t share them across customers. You can request deletion at any time.',
  ],
  [
    'Who reviews the feedback?',
    'The AI scores practice sessions against criteria you agree on with us. Each week, we review the results with your team lead and choose what to practice next. Practice replies stay in the simulation.',
  ],
  [
    'Can we use our own training platform?',
    'Yes. We can scope a white-label experience or an API integration for your learning platform. For automated support and content workflows, we also agree on which actions need human approval.',
  ],
];
