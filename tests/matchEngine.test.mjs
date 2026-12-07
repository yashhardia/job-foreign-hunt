import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMatchScore } from '../src/services/matchEngine.js';

const profile = {
  skills: ['react', 'node.js'],
  requiresVisa: false,
  experienceYears: 9,
  preferredCountries: ['germany']
};

const job = {
  skillsRequired: ['React', 'Node.js'],
  country: 'Germany',
  experienceMinYears: 5,
  visaSponsored: false,
  relocationPackage: false
};

test('perfect match scores 100 and is "Apply Immediately"', () => {
  const r = calculateMatchScore(profile, job);
  assert.equal(r.score, 100);
  assert.equal(r.tier, 'IMMEDIATE');
  assert.deepEqual(r.missingSkills, []);
});

test('weights: skills 45%, visa 25%, experience 15%, location 15%', () => {
  // visa needed, none offered, not remote -> visaScore 20: 45 + 5 + 15 + 15 = 80
  const r = calculateMatchScore({ ...profile, requiresVisa: true }, job);
  assert.equal(r.breakdown.visaScore, 20);
  assert.equal(r.score, 80);
  assert.equal(r.tier, 'APPLY');
});

test('visa sponsorship or a remote role restores the visa score', () => {
  const needsVisa = { ...profile, requiresVisa: true };
  assert.equal(calculateMatchScore(needsVisa, { ...job, visaSponsored: true }).breakdown.visaScore, 100);
  assert.equal(calculateMatchScore(needsVisa, { ...job, relocationPackage: true }).breakdown.visaScore, 100);
  assert.equal(calculateMatchScore(needsVisa, { ...job, country: 'Remote' }).breakdown.visaScore, 95);
});

test('experience is reduced in steps below the minimum', () => {
  const exp = (years) => calculateMatchScore({ ...profile, experienceYears: years }, job).breakdown.expScore;
  assert.equal(exp(5), 100);
  assert.equal(exp(4), 80);
  assert.equal(exp(3), 60);
  assert.equal(exp(1), 40);
});

test('missing skills are reported', () => {
  const r = calculateMatchScore({ ...profile, skills: ['react'] }, { ...job, skillsRequired: ['React', 'GraphQL'] });
  assert.deepEqual(r.matchingSkills, ['React']);
  assert.deepEqual(r.missingSkills, ['GraphQL']);
  assert.equal(r.breakdown.skillScore, 50);
});

test('skills are extracted from the description when the job lists none', () => {
  const r = calculateMatchScore(
    { ...profile, skills: ['react', 'docker'] },
    { country: 'Germany', experienceMinYears: 2, description: 'We use React and Kubernetes.' }
  );
  assert.deepEqual(r.matchingSkills, ['react']);
  assert.deepEqual(r.missingSkills, ['kubernetes']);
});

test('location outside the preferred countries lowers the score', () => {
  const r = calculateMatchScore(profile, { ...job, country: 'Japan' });
  assert.equal(r.breakdown.locationScore, 55);
});

test('tier boundaries follow the score', () => {
  const tierFor = (visaOffered, expYears, skills) => calculateMatchScore(
    { ...profile, skills, requiresVisa: !visaOffered, experienceYears: expYears },
    { ...job, visaSponsored: visaOffered }
  ).tier;
  assert.equal(tierFor(true, 9, ['react', 'node.js']), 'IMMEDIATE');
  assert.equal(tierFor(false, 9, ['react', 'node.js']), 'APPLY');
  // skills 100 (45) + visa 20 (5) + experience 80 (12) + location 100 (15) = 77
  assert.equal(tierFor(false, 4, ['react', 'node.js']), 'CONSIDER');
  // no matching skills: 0 + 5 + 15 + 15 = 35
  assert.equal(tierFor(false, 9, []), 'LOW');
});

test('missing profile or job returns a neutral low result', () => {
  const r = calculateMatchScore(null, job);
  assert.equal(r.score, 50);
  assert.equal(r.tier, 'LOW');
});
