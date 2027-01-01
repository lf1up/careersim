import { landingTranslation, type LandingLocale } from './lib/landing-i18n';

export function getPersonas(locale: LandingLocale) {
  const t = landingTranslation(locale);
  return [
    {
      avatar: '/avatars/brenda-vance-hr-manager.png',
      name: t('Brenda Vance'),
      role: t('HR manager · risk-averse'),
      quote: t('“Can you walk me through how you’d handle a teammate who consistently misses deadlines?”'),
    },
    {
      avatar: '/avatars/david-miller-skeptical-veteran.png',
      name: t('David Miller'),
      role: t('Senior analyst · skeptical veteran'),
      quote: t('“I’ve seen this before. What data supports the assumption that this scope is even feasible?”'),
    },
    {
      avatar: '/avatars/sarah-jenkins-overwhelmed-project-manager.png',
      name: t('Sarah Jenkins'),
      role: t('PM · overwhelmed, people-pleaser'),
      quote:
        t('“I know it’s a lot to ask, but could you possibly take this one off my plate? It would really help me out.”'),
    },
    {
      avatar: '/avatars/marcus-whitfield-timeboxed-director.png',
      name: t('Marcus Whitfield'),
      role: t('VP · time-boxed, skeptical of networking'),
      quote: t('“I’ve got about 15 minutes. What were you hoping to get out of this?”'),
    },
    {
      avatar: '/avatars/vikram-shah-pipeline-recruiter.png',
      name: t('Vikram Shah'),
      role: t('Recruiter · pipeline-pressured'),
      quote: t('“Comp is competitive — happy to discuss live! Can you do tomorrow at 3 for a quick 15-min call?”'),
    },
    {
      avatar: '/avatars/chloe-davis-anxious-junior.png',
      name: t('Chloe Davis'),
      role: t('Junior · eager, anxious to please'),
      quote:
        t('“Yes, absolutely! Sorry — just to be sure, you want me to take this all the way through to launch?”'),
    },
  ];
}

export function getExamples(locale: LandingLocale) {
  const t = landingTranslation(locale);
  const [brenda, david, sarah, marcus, vikram, chloe] = getPersonas(locale);
  return [
    {
      name: t('Salary negotiation'),
      person: brenda,
      role: t('HR manager'),
      icon: 'coins-bold',
      description: t('Make a counteroffer and explain why the role calls for a higher salary.'),
      prompt: t('This offer is at the top of our range. Why should we go higher?'),
      reply: t('I’ll be leading two teams. Based on that scope, I’d like to discuss a base of $140,000.'),
      scores: { [t('Clarity')]: 86, [t('Confidence')]: 78, [t('Evidence')]: 91 },
      tip: t('You made a clear ask. Back it up with a market comparison.'),
    },
    {
      name: t('Job interview'),
      person: vikram,
      role: t('Recruiter'),
      icon: 'briefcase-bold',
      description: t('Turn a tricky interview question into a specific story about your work.'),
      prompt: t('Tell me about a time you had to change your plan just before a deadline.'),
      reply:
        t('A supplier pulled out, so I split the launch into two phases. We shipped the core features on time.'),
      scores: { [t('Clarity')]: 92, [t('Confidence')]: 87, [t('Evidence')]: 76 },
      tip: t('The outcome is clear. Explain how you chose which features to ship first.'),
    },
    {
      name: t('Giving feedback'),
      person: chloe,
      role: t('Junior colleague'),
      icon: 'chats-circle-bold',
      description: t('Give a teammate honest feedback while keeping the conversation open.'),
      prompt: t('I thought the draft was ready. Can you tell me what I missed?'),
      reply:
        t('The data looks good. I’d like you to lead with a recommendation so the team knows what to do next.'),
      scores: { [t('Clarity')]: 94, [t('Confidence')]: 89, [t('Evidence')]: 80 },
      tip: t('You offered a specific change. Ask how she would put it into her own words.'),
    },
    {
      name: t('Pitching an idea'),
      person: david,
      role: t('Senior analyst'),
      icon: 'presentation-chart-bold',
      description: t('Defend a proposal when a skeptical stakeholder asks for proof.'),
      prompt: t('What makes you think this new process is worth the disruption?'),
      reply: t('The pilot saved our team six hours a week. I’d like to test it with one more team this month.'),
      scores: { [t('Clarity')]: 90, [t('Confidence')]: 86, [t('Evidence')]: 95 },
      tip: t('The pilot gives you a strong starting point. Mention the time it took to set up.'),
    },
    {
      name: t('Networking'),
      person: marcus,
      role: t('VP of engineering'),
      icon: 'users-three-bold',
      description: t('Make the most of a short introduction to someone you want to learn from.'),
      prompt: t('I have about fifteen minutes before my next call. What would you like to cover?'),
      reply: t('I’m about to lead my first team. What helped you move from writing code to managing people?'),
      scores: { [t('Clarity')]: 96, [t('Confidence')]: 82, [t('Evidence')]: 79 },
      tip: t('Your question suits a short meeting. Add one challenge you’re facing right now.'),
    },
    {
      name: t('Saying no'),
      person: sarah,
      role: t('Project manager'),
      icon: 'hand-palm-bold',
      description: t('Set a boundary and agree on priorities when another request lands.'),
      prompt: t('We’re short on time. Could you finish this presentation by tomorrow?'),
      reply: t('I can do that if we move the report to Friday. Which deadline matters more to the team?'),
      scores: { [t('Clarity')]: 95, [t('Confidence')]: 90, [t('Evidence')]: 85 },
      tip: t('You gave her a choice. Explain who depends on the report before she decides.'),
    },
  ] as const;
}
