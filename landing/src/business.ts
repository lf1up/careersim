import { getPersonas } from './examples';
import { landingTranslation, type LandingLocale } from './lib/landing-i18n';

export function getBusinessData(locale: LandingLocale) {
  const t = landingTranslation(locale);
  const [, david, sarah, marcus] = getPersonas(locale);
  const sessions = [
    {
      name: t('Refund request'),
      person: sarah,
      role: t('Customer'),
      rep: t('Support rep'),
      team: t('Support'),
      topic: t('Refund requests'),
      icon: 'message-processing',
      description: t('Defuse a tense refund request and give the customer a clear next step.'),
      prompt: t('I’ve waited two weeks for my refund. Where is it?'),
      reply: t('I’m sorry for the delay. I’ll check the transfer now and email you an update.'),
      checks: [t('Acknowledge the delay'), t('Explain the next step'), t('Set a follow-up time')],
      tip: t('I’ll email you by 3 pm today.'),
      strengths: t('Reps acknowledged the delay and explained what they would check.'),
      practice: t('Give the customer a specific time for the next update.'),
    },
    {
      name: t('Price objection'),
      person: marcus,
      role: t('Buyer'),
      rep: t('Sales rep'),
      team: t('Sales'),
      topic: t('Price objections'),
      icon: 'coin',
      description: t('Find out what matters to a buyer before offering a discount.'),
      prompt: t('Your quote is 20% higher. Why should we pay more?'),
      reply: t('That’s a big gap. Our price includes setup and a year of support.'),
      checks: [t('Recognize the price gap'), t('Explain what’s included'), t('Ask about priorities')],
      tip: t('What matters most to your team?'),
      strengths: t('Reps acknowledged the price gap and explained the extra services.'),
      practice: t('Find out which services matter before making a case for the price.'),
    },
    {
      name: t('Account access'),
      person: david,
      role: t('Customer'),
      rep: t('New hire'),
      team: t('Onboarding'),
      topic: t('Account access'),
      icon: 'users',
      description: t('Help new hires handle a sensitive request and know when to escalate.'),
      prompt: t('Our admin left. Can you make me the new admin?'),
      reply: t('I can help. First I’ll need to verify who owns the account.'),
      checks: [t('Offer assistance'), t('Check account ownership'), t('Explain the escalation')],
      tip: t('I’ll ask our access team to review it.'),
      strengths: t('New hires offered help and checked ownership before changing access.'),
      practice: t('Tell customers who will review their request after verification.'),
    },
  ] as const;

  const pilot = [
    {
      icon: 'message-processing',
      name: t('Pick a conversation'),
      body: t('Choose a real ticket or sales objection. We agree on what a good response sounds like.'),
    },
    {
      icon: 'users',
      name: t('Practice with AI customers'),
      body: t('We build a custom scenario and personas. Each rep gets feedback against your criteria.'),
    },
    {
      icon: 'chart-bar',
      name: t('Review progress together'),
      body: t('We meet weekly with your team lead. You get completion data, score changes and notes.'),
    },
  ] as const;

  const questions = [
    [
      t('What do we need to get started?'),
      t('Bring one conversation your team finds tricky and an example of a good response. A redacted ticket, a sales script or a short description is enough for the first call.'),
    ],
    [
      t('How soon can we start?'),
      t('A pilot usually takes a few weeks. After the discovery call, we’ll agree on the scenarios, participants and timeline with your team lead.'),
    ],
    [
      t('How is the pilot priced?'),
      t('We quote each pilot after discussing your team size, scenarios and any integrations. You can review the scope and price before deciding whether to proceed.'),
    ],
    [
      t('How do you handle our data?'),
      t('Your tickets, documents and playbooks stay in a dedicated workspace for your team. We don’t share them across customers. You can request deletion at any time.'),
    ],
    [
      t('Who reviews the feedback?'),
      t('The AI scores practice sessions against criteria you agree on with us. Each week, we review the results with your team lead and choose what to practice next. Practice replies stay in the simulation.'),
    ],
    [
      t('Can we use our own training platform?'),
      t('Yes. We can scope a white-label experience or an API integration for your learning platform. For automated support and content workflows, we also agree on which actions need human approval.'),
    ],
  ];

  return { sessions, pilot, questions };
}
