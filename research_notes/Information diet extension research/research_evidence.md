# Empirical evidence on healthy vs unhealthy information and media consumption (for a measure-only browser extension)

Scope note: These notes cover peer-reviewed and institutional research evidence only. They do not cover software products or the conceptual history of the "information diet" idea. They are current as far as searches allowed, as of Dec 2026. Where a number comes from secondary coverage rather than the primary paper, that is flagged. I did not have time to verify several well-known findings against primary sources. Those are listed under Gaps instead of being stated as fact.

---

## 1. News consumption and wellbeing (news avoidance, doomscrolling, negative news and anxiety)

### Takeaway
Heavy exposure to crisis news is consistently associated with acute stress, anxiety and depressive symptoms. Brief experimental exposure (2-4 minutes) measurably lowers mood. Causality probably runs both ways, because anxious people also seek out more news. At the population level, about 4 in 10 people now sometimes or often avoid news, and they mostly cite mood and fatigue. The most defensible measurable signals are **volume and duration of crisis or negative news per day**, **session length of continuous news scrolling**, and **check frequency**. The research supports framing these as dose and time-of-day signals rather than as "news is bad".

### Cited Findings
**Reuters Institute Digital News Report (DNR) 2025.** The survey covered about 100,000 respondents in 48 markets and was published 17 June 2025.
- 40% of people worldwide say they sometimes or often avoid the news. This matches the highest level recorded and is up from 29% in 2017. — [Journalism.co.uk summary of DNR 2025](https://www.journalism.co.uk/ten-talking-points-from-the-reuters-institute-digital-news-report-2025/); [Reuters Institute DNR 2025 landing page](https://reutersinstitute.politics.ox.ac.uk/digital-news-report/2025). (Caveat: the 40% figure was confirmed through secondary coverage. My search did not surface it on the Reuters pages themselves.)
- Among avoiders, 39% say news has a negative effect on their mood and 31% feel "worn out" by the amount of news. 29% each cite too much coverage of war and conflict, and of politics. Respondents could choose several reasons. — [Statista chart on DNR 2025](https://www.statista.com/chart/34635/why-people-actively-try-to-avoid-the-news); [Reuters Institute: why people are turning away from news](https://reutersinstitute.politics.ox.ac.uk/news/people-are-turning-away-news-heres-why-it-may-be-happening)
- Under-35s are much more likely to say news is hard to understand or follow. — [Journalism.co.uk](https://www.journalism.co.uk/ten-talking-points-from-the-reuters-institute-digital-news-report-2025/)
- Avoidance is highest in Eastern Europe: Bulgaria 63%, Croatia 61%. — [Journalism.co.uk](https://www.journalism.co.uk/ten-talking-points-from-the-reuters-institute-digital-news-report-2025/)
- Over a ten-year trend in 17 tracked countries since 2015, interest in news has fallen and avoidance has risen. — [Reuters Institute DNR 2025 overview](https://reutersinstitute.politics.ox.ac.uk/digital-news-report/2025/overview-and-key-findings-2025-digital-news-report)

**Crisis media exposure and acute stress (Holman, Garfin, Silver, UC Irvine).**
- Boston Marathon bombing (2013): acute stress was highest among people with the most bombing-related media exposure. They scored higher than people who were at the site. — [APA Spotlight](https://www.apa.org/pubs/highlights/spotlight/issue-181); [PMC review](https://pmc.ncbi.nlm.nih.gov/articles/PMC7735659)
- A popular-press account says people who consumed 6+ hours a day of bombing-related media reported more acute stress symptoms than those directly exposed. — [National Geographic](https://www.nationalgeographic.com/health/article/how-news-affects-your-brain-and-body?linkId=862895490). (Caveat: secondary source. I did not verify this threshold against the 2014 PNAS paper.)
- COVID-19 (US national samples, 2020): extensive exposure to pandemic news, and conflicting information in the news, were among the strongest predictors of pandemic-specific acute stress. — [Garfin et al. 2020, Health Psychology (PDF)](https://sites.uci.edu/sscl/files/2024/01/Garfin-et-al.-COVID19-Health-Psych-2020-3e4f745632f4be84.pdf); [UCI News 2020](https://news.uci.edu/2020/09/19/rising-stress-and-depression-in-coronavirus-related-losses-and-media-consumption/)
- A longitudinal follow-up found that hours of daily COVID media consumption predicted later distress, loneliness and traumatic-stress symptoms. — [APA press release, Oct 2022](https://www.apa.org/news/press/releases/2022/10/pandemic-restrictions-psychological-distress); [UCI Nursing](https://nursing.uci.edu/2020/09/covid-19-stress-depression)
- Silver's practical advice is to monitor how deeply you immerse yourself in bad news and to set specific times to check news. — [UCI News](https://news.uci.edu/?p=49455)

**Doomscrolling experiments and correlates.**
- Experiment (Buchanan et al., PLOS ONE 2021): 2-4 minutes of COVID-19 news on Twitter or YouTube immediately and significantly reduced positive affect and optimism compared with no exposure. Equivalent "kindness" COVID content did not reduce mood. — [PMC8513826](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8513826/)
- German survey of about 6,000 people (spring 2020): COVID media exposure was associated with severity of anxiety, depression and COVID-specific fear. Direction of causality was unclear. — [BPS Research Digest](https://bps.org.uk/research-digest/creeping-influence-doomscrolling)
- Causality caveat: people who are already anxious or intolerant of uncertainty may be predisposed to doomscroll, so the association is likely bidirectional. — [BPS Research Digest](https://bps.org.uk/research-digest/creeping-influence-doomscrolling)
- In a 2024 cross-national study (Iran, US), doomscrolling predicted existential anxiety. The association was moderate, not strong. — [BPS Research Digest](https://bps.org.uk/research-digest/creeping-influence-doomscrolling)
- A qualitative and theoretical account of pandemic doomscrolling describes it as compulsive and links it to inability to concentrate on sustained reading. — [PMC7614668](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7614668/)

### Inferences
- The evidence supports a **dose** framing: time per day on news, and specifically on crisis or conflict news, rather than whether a person reads news at all. The extension could report daily minutes on news domains and flag days or sessions far above the user's own baseline. Fixed thresholds such as "6 hours" rest on weak evidence.
- **Session structure** is a plausible proxy for doomscrolling: long unbroken sessions on news or feed pages, many short re-checks, and late-night news sessions. No validated browser-log definition of doomscrolling turned up, so this metric would be descriptive and novel.
- The Buchanan "kindness-scrolling" result suggests the valence of content matters as well as the time spent. Sentiment or topic classification of page titles (war, disaster, politics) could help separate "informed" from "distressing" consumption. This is an inference, not a validated metric.
- The DNR shows avoidance is common and has costs too, such as being less informed. A healthy-diet summary should not simply reward low news time. Regular, bounded check-ins, as Silver suggests, are the evidence-aligned pattern.

### Gaps
- I found no meta-analysis of news exposure and mental health specific to COVID in this search. The evidence above comes from individual cross-sectional, longitudinal and experimental studies.
- I could not verify DNR 2025 figures against the primary report pages. The DNR 2026 edition (expected June 2026) was not retrieved, so newer figures may exist.
- I found no study that defines doomscrolling from objective browsing logs. Existing measures are self-report scales.

---

## 2. Fragmented attention and task switching (media multitasking, attention residue, screen switching)

### Takeaway
Gloria Mark's logging studies show that average attention on a single screen fell from about 2.5 minutes in 2003 to about 75 seconds in 2012 and about 47 seconds in 2016-2020. People underestimate their own switching by about half. Leroy's experiments show that switching away from unfinished work leaves "attention residue" that impairs the next task. The famous Ophir, Nass & Wagner (2009) finding that heavy media multitaskers are more distractible has largely failed to replicate. The meta-analytic association is small (d of about 0.17) and becomes nonsignificant after correcting for small-study bias. **Tab and domain switch rate, and median dwell time per page or focused stretch, are directly measurable in a browser and are the best-grounded signals here.** Claims that multitasking degrades trait cognition should not be made.

### Cited Findings
**Gloria Mark (UC Irvine): screen-switching logs.**
- Average time on one screen before switching was about 2.5 minutes in 2003 and 75 seconds in 2012. The average across studies from 2016 to 2020 was 47 seconds, with one report giving a median of 40 seconds. — [University of California News, "Can't pay attention? You're not alone"](https://www.universityofcalifornia.edu/news/cant-pay-attention-youre-not-alone); [TED podcast transcript with Gloria Mark](https://www.ted.com/podcasts/why-a-digital-detox-wont-reset-your-attention-span-with-gloria-mark-transcript)
- Mark reports that other researchers replicated the figure, finding about 50 and about 44 seconds. — [TED transcript](https://www.ted.com/podcasts/why-a-digital-detox-wont-reset-your-attention-span-with-gloria-mark-transcript)
- When asked to estimate, people guessed about 15 switches per hour. Logged switching was over 30 per hour. — [UC News](https://www.universityofcalifornia.edu/news/how-sharpen-your-attention-and-meet-your-goals-2024?app=1)
- Interruption research: about 82% of interrupted work was resumed the same day, after an average of about 23 minutes 15 seconds. This is a separate study, not the screen-switch counts. — [Dropbox blog interview with Gloria Mark](https://blog.dropbox.com/topics/work-culture/gloria-mark-how-to-get-your-attention-span-back)
- Mark argues a digital detox will not "reset" attention span. Her emphasis is on awareness of switching and on rhythms. — [TED transcript](https://www.ted.com/podcasts/why-a-digital-detox-wont-reset-your-attention-span-with-gloria-mark-transcript)
- Caveat: these figures come mainly from Mark's book and talks, and from UC press coverage. I did not locate the individual peer-reviewed papers or their samples, which are typically small information-worker samples.

**Attention residue (Sophie Leroy, 2009, OBHDP 109(2):168-181).**
- In two experiments, people who switched away from an unfinished task had more residual thoughts about it and performed worse on the next task. Finishing the first task under time pressure helped people disengage and improved performance on the next task. — [RePEc/IDEAS record](https://ideas.repec.org/a/eee/jobhdp/v109y2009i2p168-181.html); [EconBiz record](https://www.econbiz.de/Record/why-is-it-so-hard-to-do-my-work-the-challenge-of-attention-residue-when-switching-between-work-tasks/10005066925)
- Samples were 84 and 78 undergraduates, using a word task followed by a CV-evaluation task. — [BPS Research Digest](https://bps.org.uk/research-digest/surprising-benefits-time-pressure-work). Caveat: these are small lab samples of students. Effect sizes were not retrievable (paywalled), and I found no large preregistered replication.

**Media multitasking and cognitive control: the replication record.**
- Ophir, Nass & Wagner (2009, PNAS) reported that heavy media multitaskers did worse at filtering distractors and at task switching. Wiradhany & Nieuwenstein (2017) ran two replications with 14 tests at an average power of 0.81. Only 5 of 14 tests were significant, and only 2 held up under Bayesian analysis. — [Wiradhany & Nieuwenstein 2017, Attention, Perception & Psychophysics (PMC5662702)](https://pmc.ncbi.nlm.nih.gov/articles/PMC5662702)
- Their meta-analysis of 39 effect sizes found a weak association between media multitasking and distractibility. It became nonsignificant after correcting for small-study effects. — [PMC5662702](https://pmc.ncbi.nlm.nih.gov/articles/PMC5662702); [Springer](https://link.springer.com/article/10.3758/s13414-017-1408-4)
- Other failed replications of the change-detection finding: Cardoso-Leite et al. 2015, Gorman & Green 2016, Uncapher, Thieu & Wagner 2015. — [PMC5662702](https://pmc.ncbi.nlm.nih.gov/articles/PMC5662702)
- Parry & le Roux (2021) revisited the literature after a decade. They cite the pooled "distractibility" association as d = 0.17 (small). — [PMC7614709](https://pmc.ncbi.nlm.nih.gov/articles/PMC7614709)

### Inferences
- **Directly measurable in a browser:** tab activations per hour, distinct domains per hour, median continuous dwell on a page or domain, and the number and length of uninterrupted stretches on one task or domain (for example, stretches of 10 minutes or more). Mark's 47-second benchmark gives users a reference point. Because people underestimate their switching about twofold, showing logged switch counts may itself correct awareness (see section 8).
- Leroy's work suggests flagging **switches away from long-form or work pages to feeds and news**, which leave tasks unfinished, rather than all switches.
- The extension should not claim that a high switch rate damages attention capacity. The trait-level evidence did not replicate. The defensible claim is situational: switching in the moment costs time and performance on the current task.

### Gaps
- I could not locate the primary peer-reviewed sources and sample sizes behind Mark's 47-second figure.
- I found no validated browser-only metric of "fragmentation" linked to wellbeing outcomes. The links are to task performance and stress in lab or workplace studies.

---

## 3. Depth of reading: long-form vs skimming; digital vs print comprehension

### Takeaway
Two meta-analyses agree that comprehension is a little worse on screen than on paper: Delgado et al. (2018), g = -0.21, 54 studies, n = 171,055, and Clinton (2019), g = -0.25. The penalty applies to **informational or expository** texts, not narrative ones. It is larger under **time pressure**, and it has been **growing over publication years**. Screen readers are also more overconfident about their comprehension. The mechanism researchers propose (the "shallowing hypothesis", Wolf's concern about skimming) is that screens invite fast, shallow processing. That suggests **reading dwell time relative to text length, scroll speed, and completion** as measurable depth proxies.

### Cited Findings
- **Delgado, Vargas, Ackerman & Salmerón (2018), Educational Research Review 25:23-38.** The meta-analysis covered 2000-2017 studies: 38 between-participant and 16 within-participant studies, with 171,055 participants. Both designs gave the same paper advantage (Hedges' g = -0.21). There were three significant moderators. (1) The paper advantage increased under time-constrained reading compared with self-paced reading. (2) It held for informational or mixed texts but not narrative-only texts. (3) It increased with publication year. — [Delgado et al. 2018 preprint PDF (uv.es)](https://www.uv.es/lasalgon/papers/Delgado%202018%20dont%20throw%20away%20your%20printed%20books.pdf) (abstract verified from the full text)
- **Clinton (2019), Journal of Research in Reading 42(2):288-325.** This review covered 29 reports with 33 studies. Reading performance on screens was worse than on paper (random-effects g = -0.25). The penalty held for expository texts, with no difference for narrative texts. There was no reliable difference in reading time across 14 studies. Readers' judgments of their own performance (calibration) were more accurate on paper (g = 0.20, 11 studies). — [Reading Rockets summary](https://www.readingrockets.org/research-by-topic/reading-paper-compared-screens-systematic-review-and-meta-analysis); [DOI record via Zendy](https://zendy.io/title/10.1111/1467-9817.12269)
- Salmerón et al. (2023) describe the Delgado finding as a significant small effect: lower comprehension on digital devices, especially for expository texts and under time constraints. — [Salmerón 2023 manuscript (uv.es)](https://www.uv.es/lasalgon/papers/Salmeron%202023%20manuscript_tablets.pdf)
- Education Week reported Clinton's paper advantage as small but statistically significant. — [EdWeek, April 2019](https://www.edweek.org/teaching-learning/reading/2019/04)

### Inferences
- The moderators point to measurable signals. The extension can estimate **reading speed** as words on page ÷ active dwell time, and flag "skim" visits (for example, reading speed far above about 250-300 wpm, or less than X% scrolled) versus "deep" reads. It can also track the **share of time on long-form informational pages** (word count above some threshold) that is actually read to completion. Those reading-speed and word-count thresholds are design assumptions, not findings from these papers.
- Time pressure increases the screen penalty. Reading in short bursts between switches (section 2) is plausibly the worst case for comprehension. Pairing a depth metric with a switching metric is coherent with the evidence.
- Overconfidence on screens (Clinton's calibration result) suggests users may overestimate how deeply they read. Objective dwell and scroll data could correct that, much as logged switch counts correct switching estimates.

### Gaps
- I did not retrieve primary sources for Maryanne Wolf's arguments ("Reader, Come Home", the "deep reading" thesis). Her work is largely argument plus a synthesis of others' findings, not a single effect size.
- I found no validated study tying browser-measured dwell or scroll metrics to comprehension outcomes. Eye-tracking and lab studies exist, but they were not retrieved here.

---

## 4. Social media use and wellbeing (active vs passive; Haidt/Twenge vs Orben/Przybylski/Odgers)

### Takeaway
Average associations between social media or screen use and wellbeing are **negative but small**. Orben & Przybylski found that technology use explains at most 0.4% of variance in adolescent wellbeing (n = 355,358). Reanalyses that focus on girls and on social media specifically find somewhat larger effects (median betas of about -0.11 to -0.24). The best-known randomized deactivation experiment (Allcott et al. 2020, n = 2,743) found a **0.09 SD** improvement in subjective wellbeing after 4 weeks off Facebook. The "active is good, passive is bad" rule is **weakly supported**. A 141-study meta-analysis found mostly negligible effects, and person-specific analyses show passive browsing harms only a minority (about 20%) of adolescents. The debate over causality and population-level harm (Haidt/Twenge vs Orben/Przybylski/Odgers) is unresolved.

### Cited Findings
- **Orben & Przybylski (2019), Nature Human Behaviour 3:173-182.** Specification-curve analysis across three large datasets (n = 355,358) found a negative but small association, explaining at most 0.4% of the variation in adolescent wellbeing. For comparison, wearing glasses had a more negative association, and eating potatoes had nearly as negative an association. Bullying and marijuana use had associations 2.7 and 4.3 times more negative. The authors concluded that these effects are too small to warrant policy change. — [Oxford news release](https://www.ox.ac.uk/node/1434409); [Nature Human Behaviour/Springer](https://link.springer.com/article/10.1038/s41562-018-0506-1); [OII](https://www.oii.ox.ac.uk/technology-use-explains-at-most-0-4-of-adolescent-wellbeing/)
- **Twenge, Haidt et al. reanalysis.** A specification-curve reanalysis by Twenge, Haidt, Lozano & Cummins found that more use was associated with worse mental health among girls, with median betas from -0.11 to -0.24. — reported in [Richard Hanania, "How I changed my mind on social media and teen depression"](https://www.richardhanania.com/p/how-i-changed-my-mind-on-social-media) (secondary, Substack). Haidt's side argues that individual-level estimates understate harm because "much and perhaps most of the action is in the emergent network effects." — [After Babel](https://www.afterbabel.com/p/the-case-for-causality-part-1?open=false)
- Correlations cited in the debate are r of about 0.11 in a 12-study meta-analysis. A critic puts Haidt's cited depression effect sizes at 0.07-0.22. — [TruthBased review](https://www.truthbased.org/does-social-media-harm-teenagers-mental-health); [Your Parenting Mojo](https://yourparentingmojo.com/captivate-podcast/anxious-generation-part-2-social-media-research/) (secondary and advocacy sources; verify against primary papers)
- **Ferguson's meta-analysis of reduction experiments** found that reducing social media use had no impact on mental health. Haidt's group disputes this. They argue that many negative effects reflect short-term withdrawal, that one included study was a 2-week reduction among German Facebook users, and that no included study was of teenagers. — [After Babel critique](https://www.afterbabel.com/p/the-case-for-causality-part-1?open=false)
- **Allcott, Braghieri, Eichmeyer & Gentzkow (2020, AER), RCT.** 2,743 Facebook users were randomized to 4 weeks of deactivation. Deactivation produced a 0.09 SD improvement in subjective wellbeing and more offline socializing. — [Richard Hanania (secondary)](https://www.richardhanania.com/p/how-i-changed-my-mind-on-social-media)
- The state of the debate: Odgers and colleagues argue that current evidence cannot establish whether reducing social media improves teen mental health. Policy pushes such as teen bans proceed amid "messy" scientific disagreement. — [Route Fifty, Nov 2024](https://www.route-fifty.com/digital-government/2024/11/governments-are-pushing-teen-social-media-bans-behind-scenes-messy-fight-over-science/400939/)
- **Active vs passive. Valkenburg, van Driel & Beyens (2022), New Media & Society 24(2):530-549.** This critical scoping review of 2017-2021 studies found the "active use improves wellbeing, passive use harms it" hypothesis weakly supported. The literature was too heterogeneous to meta-analyse. — [SAGE](https://journals.sagepub.com/doi/10.1177/14614448211065425); [UvA PDF](https://pure.uva.nl/ws/files/68871720/14614448211065425.pdf)
- **Valkenburg et al. (2022, JCMC), person-specific experience sampling.** The passive-use hypothesis (browsing lowers wellbeing) held for about 20% of adolescents and was rejected for about 80%. — [UvA PDF](https://pure.uva.nl/ws/files/69982517/zmab015.pdf)
- **Godard et al. (JCMC, 2023/24) meta-analysis.** It pooled 141 studies (N ≈ 145,000) and 897 effect sizes for active and passive use across 13 outcomes. Most effect sizes were negligible. One exception was a small positive association between active use and wellbeing (r = .15). — [Crossref record 10.1093/jcmc/zmad055](https://api.crossref.org/works/10.1093%2FJCMC%2FZMAD055)
- **Measurement caveat.** Parry et al. (2021, Nature Human Behaviour 5:1535-1547) meta-analysed 106 effect sizes. Self-reported media use correlates only moderately with logged use and rarely matches it accurately. Scales of "problematic use" correlate even more weakly with logs. Much of the wellbeing literature rests on self-report. — [Illinois Experts record](https://experts.illinois.edu/en/publications/a-systematic-review-and-meta-analysis-of-discrepancies-between-lo/); [Gwern-hosted PDF](https://www.gwern.net/doc/psychology/2021-parry.pdf); [CORE PDF](https://core.ac.uk/download/481136497.pdf)

### Inferences
- For an adult personal tool, the evidence does not justify presenting social media minutes as a wellbeing score. Effects are small on average and heterogeneous across people. **Within-person tracking, comparing the user against their own baseline and their own mood notes, fits the "20% vs 80%" heterogeneity finding better** than population norms do.
- The active/passive split is measurable in a browser: posting, commenting and typing events versus pure scroll or read time on social domains. However, the evidence that the split predicts wellbeing is weak, so it should be shown as descriptive.
- Logged data is more valid than recall (Parry 2021). This supports the extension's core premise: users' beliefs about their own use are likely miscalibrated.

### Gaps
- I did not retrieve primary text for Allcott et al. 2020, the Twenge/Haidt reanalysis, Ferguson's meta-analysis (2024, Psychology of Popular Media), or the exact pooled r in Parry 2021. The numbers above come partly from secondary sources.
- Other relevant work I did not search or verify: Allcott et al. 2024 (PNAS) deactivation before the 2020 election; Hancock et al. meta-analysis; Vuorre & Przybylski's global Gallup analyses; Odgers' 2024 Nature review of "The Anxious Generation". The National Academies 2023 report was mentioned in passing in a secondary source.
- Most of this literature concerns adolescents. Evidence specific to adults, and to general web reading as opposed to social media, is thinner.

---

## 5. Diversity of sources, filter bubbles and echo chambers

### Takeaway
Behavioral evidence finds that most people's online news diets are **moderate and overlapping** across partisans, not sealed bubbles. Echo chambers are concentrated in a small, highly engaged and politically active minority. On Facebook, **individuals' own click choices narrowed cross-cutting exposure more than algorithmic ranking did** (Bakshy et al. 2015). Diversity is usually measured with domain-level audience-ideology scores (slant), overlap or segregation indices, and the share of cross-cutting or mainstream sources. All of these can be computed from browser history using published domain-score lists.

### Cited Findings
- **Bakshy, Messing & Adamic (2015), Science 348:1130-1132.** The study used de-identified data on 10.1 million US Facebook users with self-reported ideology, July 2014-January 2015. Relative to what friends shared, News Feed ranking reduced cross-cutting content by about 5% for conservatives and about 8% for liberals. Individual click choice limited exposure to cross-cutting content more than ranking did. — [Facebook Research blog](https://research.facebook.com/blog/2015/5/exposure-to-diverse-information-on-facebook-2/); [AAAS](https://www.aaas.org/news/science-users-are-main-filters-political-content-facebook); [Solomon Messing publication page](https://solomonmg.github.io/publications/bakshy-2015-exposure/). Caveats: the authors were Facebook employees, the study was limited to users who self-reported ideology, and sources describe the 5%/8% comparisons in slightly different terms.
- **Guess (2021), "(Almost) Everything in Moderation," American Journal of Political Science (DOI 10.1111/ajps.12589).** This large-N passive web-tracking study (YouGov/Wakoopa panels, 2015 and 2016) found that most Americans across the spectrum have fairly centrist online media diets. About a quarter of their consumption goes to mainstream news sites and portals. — [Princeton record](https://collaborate.princeton.edu/en/publications/almost-everything-in-moderation-new-evidence-on-americans-online-/); [Nieman Lab coverage](https://www.niemanlab.org/2020/07/republicans-and-democrats-read-a-lot-of-the-same-news-what-they-do-with-it-is-a-different-question/)
- In the same study, Democrats' and Republicans' diet distributions overlapped by nearly 65% in 2015 and roughly 50% in 2016. A small group with the most polarized diets was more likely to vote in primaries and general elections. — [Nieman Lab](https://www.niemanlab.org/2020/07/republicans-and-democrats-read-a-lot-of-the-same-news-what-they-do-with-it-is-a-different-question/); [NYU CDS](https://cds.nyu.edu/?p=8700)
- Replication data is on Harvard Dataverse (DOI 10.7910/DVN/ZFE3NE). — [Catalog record](https://krishi.icar.gov.in/ohs-2.3.1/index.php/record/view/917718)
- **Measurement approach used in ranking research:** "political audience diversity", meaning the spread of partisanship among a domain's audience, has been proposed as a quality signal. Domains with more ideologically diverse audiences tend to be more reliable. — [Bhadani et al., "Political audience diversity and news reliability in algorithmic ranking," arXiv 2007.08078](https://arxiv.org/pdf/2007.08078)

### Inferences
- For one user, the extension can compute (a) the **number of distinct news sources per week**, (b) **concentration**, for example a Herfindahl index or the share of the top 1-3 domains, (c) the **mean and spread of domain slant**, using published domain-level ideology scores, and (d) the **share of cross-cutting sources** relative to the user's modal slant. These mirror the metrics used in the web-tracking literature.
- Because the literature finds individual choice matters more than algorithms, a self-measurement tool that shows the user their own concentration is aimed at the right lever.
- The evidence does not support telling users that low diversity causes harm. The normative case for diversity rests largely on democratic theory, and the empirical effects of increased diversity on attitudes are mixed (not covered by retrieved sources). Present diversity as descriptive.

### Gaps
- I did not retrieve the 2023 Meta/US 2020 Election studies (Guess et al., Nyhan et al., González-Bailón et al. in Science/Nature). These found substantial ideological segregation in Facebook news exposure, but that experimentally altering feeds (chronological feed, reduced like-minded content) had small or no effects on polarization over 3 months. They are a key recent update, but I did not verify them in this session.
- I did not retrieve Flaxman, Goel & Rao (2016), which used browsing data from 50,000 users. It found that social media and search are associated with greater ideological distance between individuals but also greater exposure to opposing views.
- I did not retrieve a standard published list of domain ideology scores for reuse. Commonly used ones are Bakshy et al. 2015's 500-domain alignment scores and Robertson et al. 2018's partisan audience bias scores, but I could not verify them here.

---

## 6. Misinformation and low-quality source exposure: measurement with browsing data

### Takeaway
Researchers measure exposure to misinformation at the **domain level**. They match visited URLs against curated lists of low-credibility or "untrustworthy" domains. Common sources are Grinberg et al.'s 490-domain list, Allcott & Gentzkow's list, NewsGuard ratings (0-100, untrustworthy if below 60 or 70), and Lin et al.'s (2023) aggregate quality scores for about 11,500 domains. A consistent finding is that exposure is **highly concentrated**. About 1% of users account for about 80% of fake-news exposures on Twitter, and low-credibility news is a small share of most people's news diets (about 6% of news consumption in Grinberg's sample).

### Cited Findings
- **Grinberg, Joseph, Friedland, Swire-Thompson & Lazer (2019), Science.** The sample was 16,442 Twitter accounts matched to registered voters, August-December 2016. About 1% of users accounted for 80% of exposures to fake news sources, and about 0.1% accounted for about 80% of fake-news shares. Fake news was about 6% of all news consumption and was concentrated among conservative voters. — [AAAS](https://www.aaas.org/news/very-few-engaged-fake-news-sources-2016-election); [HKS summary](https://www.hks.harvard.edu/publications/fake-news-twitter-during-2016-us-presidential-election); [Paper PDF (BGU)](https://sel.sise.bgu.ac.il/assets/pubs/fake-news-science-2019.pdf); [Supplementary materials](https://sel.sise.bgu.ac.il/assets/pubs/fake-news-science-sm-2019.pdf). The sharing share is reported as 80% in some summaries and 81% in others.
- Grinberg's conclusions about limited reach contrast with Vosoughi et al. (2018, Science), which found false news spreads farther and faster. A Perspective by Ruths argues the two are compatible given their different definitions of "fake news". — [EurekAlert](https://www.eurekalert.org/news-releases/610373)
- **Domain-list method (Guess, Nyhan & Reifler line of work).** Follow-up work for the 2020 US election combined 490 domains from Grinberg et al., 66 from Allcott & Gentzkow, and 1,240 domains NewsGuard classed as "repeatedly publishing false content". — [NewsGuard-hosted paper: "Exposure to Untrustworthy Websites in the 2020 US Election"](https://www.newsguardtech.com/wp-content/uploads/2022/02/Exposure-to-Untrustworthy-Websites-in-the-2020-US-Election.pdf); [Journal of Online Trust & Safety: Untrustworthy website exposure and election beliefs](https://tsjournal.org/index.php/jots/article/download/250/93)
- **NewsGuard thresholds.** Domains are scored 0 (very poor) to 100 (exceptional). Studies treat scores below 60 or below 70 as untrustworthy. — [PNAS Nexus: Social media sharing of low-quality news sources by political elites](https://academic.oup.com/pnasnexus/article/1/4/pgac186/6695314); [Journal of Online Trust & Safety](https://tsjournal.org/index.php/jots/article/download/250/93)
- **Lin et al. (2023) domain quality ratings** aggregate expert ratings from several sources, including Ad Fontes Media, Iffy and fact-checkers, into scores for about 11,520 domains. They are often used alongside NewsGuard as a second trustworthiness measure. — [OSF preprint: Exposure to untrustworthy news media then and now](https://files.osf.io/v1/resources/5ndjx_v1/providers/osfstorage/6867a7c5475bffe24a9ff2b3?action=download&direct=&version=1)
- **Coverage limitation in practice (German web tracking 2017-2024).** Only about 1.6% of tracked visits could be labeled with NewsGuard ratings, because most visits are apolitical or unrated. The authors note that NewsGuard labels are proprietary and cannot be shared, and that the web-tracking data cannot be opened because of privacy. — [Journal of Quantitative Description: Little change in a changing landscape](https://journalqd.org/article/download/9620/7982); [ResearchGate](https://www.researchgate.net/publication/403336642_Little_change_in_a_changing_landscape_Tracking_exposure_to_untrustworthy_news_in_Germany_from_2017_to_2024)
- Studies of 2020 election beliefs found selective exposure to untrustworthy sites, with an ideological asymmetry. — [Journal of Online Trust & Safety](https://tsjournal.org/index.php/jots/article/download/250/93); [Nyhan et al. working paper (Columbia)](https://business.columbia.edu/sites/default/files-efs/imce-uploads/nyhan-fraud-exposure-online.pdf)

### Inferences
- A personal extension can reproduce the research method directly: match visited domains against an open quality list such as Lin et al. 2023, which is openly published, unlike NewsGuard. It can then report **the share of news visits, or news minutes, to low-quality domains** and **the average quality score of the week's news diet**.
- Expect very low coverage. Most visits will not be news and will be unrated, so the metric should be computed over rated news visits only, with the denominator shown.
- Domain-level labels misclassify individual articles: good outlets publish errors, and poor outlets publish accurate items. This is a known limitation of the whole literature. Present results as "source quality", not "misinformation consumed".
- Concentration findings imply most users will score near zero. The signal is mainly informative for the minority with heavy exposure, and as a week-to-week trend.

### Gaps
- I did not retrieve the primary Guess, Nyhan & Reifler (2020, Nature Human Behaviour) 2016 paper. Its commonly cited figures (for example, about 44% of Americans visited an untrustworthy site in the final weeks of the 2016 campaign, heavily concentrated among older and conservative users) could not be verified in this session.
- I did not confirm Lin et al. 2023's journal (believed to be PNAS Nexus) or its licensing terms.

---

## 7. Academic studies using browser-history / web-tracking data, and URL classification methods

### Takeaway
The main approach is **opt-in passive tracking panels**, such as YouGov/Wakoopa panels and the German panels above. Researchers classify URLs mostly at the **domain level** using curated lists: news-domain lists, partisan-slant scores, and credibility lists. Sometimes they add URL-path heuristics or text classification to separate "hard news" articles from other pages on news domains. Key lessons: logged data beats self-report (Parry 2021); most browsing is non-news (news is a small share); and domain-level classification leaves most traffic unlabeled.

### Cited Findings
- Guess (2021) introduced and validated large-N passive web-tracking data on Americans' online media consumption in 2015 and 2016, using YouGov panels with Wakoopa tracking software. An earlier working paper, "Media Choice and Moderation: Evidence from Online Tracking Data", used the same data. — [Princeton record](https://collaborate.princeton.edu/en/publications/almost-everything-in-moderation-new-evidence-on-americans-online-/); [CORE (working paper)](https://core.ac.uk/download/161452994.pdf)
- A German web-tracking study covering 2017-2024 classified visits with NewsGuard labels. Only about 1.6% of visits were labelable, since most traffic is apolitical. — [Journal of Quantitative Description](https://journalqd.org/article/download/9620/7982)
- Domain lists in common use include the Grinberg et al. 490-domain fake-news list, Allcott & Gentzkow's list, NewsGuard, and Lin et al. 2023 aggregate ratings. — [NewsGuard-hosted 2020 election paper](https://www.newsguardtech.com/wp-content/uploads/2022/02/Exposure-to-Untrustworthy-Websites-in-the-2020-US-Election.pdf); [OSF preprint](https://files.osf.io/v1/resources/5ndjx_v1/providers/osfstorage/6867a7c5475bffe24a9ff2b3?action=download&direct=&version=1)
- Self-reported digital media use correlates only moderately with logs (106 effect sizes), which supports logged measurement. — [Parry et al. 2021](https://experts.illinois.edu/en/publications/a-systematic-review-and-meta-analysis-of-discrepancies-between-lo/)
- Logging studies of switching (Mark) found that people's own estimates were about half the logged switch rate. — [UC News](https://www.universityofcalifornia.edu/news/how-sharpen-your-attention-and-meet-your-goals-2024?app=1)

### Inferences
- A practical classification stack for the extension, following research practice:
  1. Domain category, from a curated news-domain list and a general taxonomy.
  2. Domain quality, from Lin et al. 2023.
  3. Domain slant, from published audience-ideology scores.
  4. Page-level features measured locally: word count, dwell time, scroll depth, and title keywords or sentiment for topic and valence.

  Steps 1-3 mirror published methods. Step 4 is an extension beyond them and would be unvalidated.
- Expect "news" to be a minority of browsing time. Weekly summaries should give the news-share denominator explicitly.

### Gaps
- I could not verify specific URL-classification methodology details, such as how studies separate article pages from homepages, or which general category taxonomies they use (for example, Curlie/DMOZ or commercial categorizers). This needs targeted retrieval, for example of the methods sections of Guess 2021 and Flaxman et al. 2016.
- I did not retrieve Pew Research Center reports for this question.

---

## 8. Self-tracking / quantified-self interventions for digital behavior

### Takeaway
Evidence that **merely showing people their usage data** changes behavior is **thin and mixed**. Field deployments that combine feedback with **user-defined goals, reflection prompts, or timeouts** show modest reductions targeted at the apps users themselves consider a poor use of time. For example, MyTime (n = 23, 2 weeks) cut time on those apps by 21% with no change to "good" apps. Passive dashboards alone have weaker support. One small RCT of real-time feedback (on sedentary behavior, not screens) changed awareness, keeping self-estimates accurate, but not behavior. For a measure-only extension, the most evidence-aligned design goal is **awareness and calibration**, correcting the roughly twofold underestimate people make of their own use and switching. Behavior change is likelier if the summary invites **user-set intentions and reflection**.

### Cited Findings
- **MyTime (Hiniker, Hong, Kohno & Kientz, CHI 2016, DOI 10.1145/2858036.2858403).** A formative survey of 232 MTurk users found 58% wanted to use their phone "a little less" and 16% "much less". 79% of desired changes involved cutting back. In a 2-week deployment (n = 23, with a one-week passive baseline), participants reduced time on apps they rated as a poor use of time by 21%, while time on apps they rated a good use of time was unchanged. Users' self-defined goals predicted which features they engaged with and how much they changed. Caveats: there was no control group, the sample was very small, and the intervention included a "timeout" limit feature as well as passive information. — [MyTime paper PDF (UW)](https://homes.cs.washington.edu/~yoshi/papers/MyTimeCameraReady.pdf) (abstract and design verified from the full text)
- **TimeAware (Kim, Cho & Lee, CHI 2016).** This self-monitoring system for computer use paired an ambient widget, to raise self-awareness and lower the cost of accessing feedback, with a web dashboard. It tested framing effects: emphasizing distracting time versus productive time. — [TimeAware PDF (UMD)](https://terpconnect.umd.edu/~choe/download/CHI-2016-Kim-TimeAware.pdf); [Penn State record](https://pure.psu.edu/en/publications/timeaware-leveraging-framing-effects-to-enhance-personal-producti/). I did not retrieve its outcome data. I recall that the negative framing (distracting time) improved productivity more, but this is unverified (see Gaps).
- **Wellspent RCT (JMIR mHealth and uHealth, 2026).** Personalized full-screen reminders, shown when a self-set social media limit was exceeded, significantly reduced daily screen time on the most problematic app compared with control. Note this is a reminder or limit intervention, not pure tracking. — [JMIR mHealth 2026;e56824](https://mhealth.jmir.org/2026/1/e56824)
- **Feedback without behavior change (analogous domain).** In a double-blind RCT (n = 49) of real-time smartphone self-monitoring feedback on sedentary behavior, objectively measured sitting did not change. The intervention group's estimates of their sedentary time stayed accurate, while the control group underestimated. — [Yamamoto et al. 2020, J Occupational Health (PMC7448798)](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7448798/)
- **A registered trial in progress** pairs screenshot-based self-monitoring (iOS Screen Time or Android Digital Wellbeing) with structured reflection prompts, against a no-monitoring control. — [ClinicalTrials.gov NCT07511374](https://clinicaltrials.gov/study/NCT07511374)
- **Broader screen-time interventions** for youth (multicomponent school or family programs) often show no significant effects on total screen time. Examples are the Movimente cluster RCT (Brazil) and the SWITCH trial. — [Movimente (PMC8515678)](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8515678/); [SWITCH process evaluation (PMC4881049)](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4881049/)
- **From weight-loss self-monitoring research:** adding individualized feedback and reminders improved self-monitoring adherence. Engagement with tracking itself decays without prompts. — [PMC4846785](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4846785/)
- **Calibration rationale:** people underestimate switching about twofold (Mark), and self-reports correlate only moderately with logs (Parry et al. 2021). — [UC News](https://www.universityofcalifornia.edu/news/how-sharpen-your-attention-and-meet-your-goals-2024?app=1); [Parry et al. 2021](https://experts.illinois.edu/en/publications/a-systematic-review-and-meta-analysis-of-discrepancies-between-lo/)

### Inferences
- A weekly summary is a low-intensity, delayed-feedback intervention. The evidence suggests it will improve **awareness and calibration** more reliably than it changes behavior.
- Behavior change in the studies above came from **personal relevance**: users labeling their own "good" vs "poor" uses, as in MyTime. Letting users tag which domains or categories they consider valuable, then reporting against their own goals, is the most evidence-consistent design that still does not block anything.
- Framing likely matters, per TimeAware. A design option is to show "time on sources you marked low-value" rather than neutral totals. Its exact effect is unverified.
- Expect novelty effects and engagement decay. Most deployments ran 2-4 weeks, so long-term effects are unknown.

### Gaps
- I found no large, controlled study of a **passive browser-history dashboard or weekly summary** alone on awareness or behavior. This is a real gap in the literature, not only in this search.
- TimeAware outcome numbers, the ACM CHI digital-wellbeing literature reviews (for example, Roffarello & De Russis 2019 on digital wellbeing apps; Lyngs et al. 2019 on self-control tools), and RescueTime-based studies were not retrieved or verified.
- Long-term (more than 3 months) effects of self-tracking digital behavior are largely unstudied in the retrieved sources.
