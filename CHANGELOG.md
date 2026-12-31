# Changelog

## [0.10.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.9.0...ntasks-v0.10.0) (2026-12-31)


### Features

* **api:** find a service's app by its addresses and take over its new name ([#412](https://github.com/notice-cx/Ntasks/issues/412)) ([debd87b](https://github.com/notice-cx/Ntasks/commit/debd87b924a835e6061c4ff0fae6a326442795d6))
* let visitors try real Ntasks decisions in a sample workspace ([#400](https://github.com/notice-cx/Ntasks/issues/400)) ([c51eab5](https://github.com/notice-cx/Ntasks/commit/c51eab500eebea902a29ca73436a05dca1f2023e))
* open the demo on a handoff from Claude to Codex ([#403](https://github.com/notice-cx/Ntasks/issues/403)) ([f7da0db](https://github.com/notice-cx/Ntasks/commit/f7da0db2cf4b5f93ad4aa79a7fb966f735a38adf))
* rank search by best match with a full-text index ([#406](https://github.com/notice-cx/Ntasks/issues/406)) ([355c188](https://github.com/notice-cx/Ntasks/commit/355c188ed1c028c460d9920dc39b609db87c778a))
* show Claude handing a task to Codex in the demo ([#404](https://github.com/notice-cx/Ntasks/issues/404)) ([955cdef](https://github.com/notice-cx/Ntasks/commit/955cdefbe5b1a6a59322a8b961f5929cb92b2288))
* show work an agent committed but never pushed ([#407](https://github.com/notice-cx/Ntasks/issues/407)) ([131a6c8](https://github.com/notice-cx/Ntasks/commit/131a6c84ae5eeeadbfa682cebecd5ffc7759d463))
* **ui:** end an agent's access from Settings ([#391](https://github.com/notice-cx/Ntasks/issues/391)) ([2a877b8](https://github.com/notice-cx/Ntasks/commit/2a877b86330e0fa21778926af3cc7f5e577aa186))


### Bug Fixes

* **api:** answer 200 when an agent ends a token Ntasks does not know ([#408](https://github.com/notice-cx/Ntasks/issues/408)) ([e857514](https://github.com/notice-cx/Ntasks/commit/e85751403a06a00775207e3cc90ff1d6462a25f1))
* **api:** end a removed member's agent sign-ins at once ([#395](https://github.com/notice-cx/Ntasks/issues/395)) ([af94359](https://github.com/notice-cx/Ntasks/commit/af9435938ce89631f38bb9a39c8179f31b126463))
* **api:** give each connected app its own access request limit ([#389](https://github.com/notice-cx/Ntasks/issues/389)) ([5322216](https://github.com/notice-cx/Ntasks/commit/5322216833e1f8404b4447aa1bbc2b58f9460ad9))
* **api:** keep an ended agent's old tokens from working again ([#392](https://github.com/notice-cx/Ntasks/issues/392)) ([9f418f1](https://github.com/notice-cx/Ntasks/commit/9f418f150140f21e53df88245b7e45743d77262f))
* **api:** keep an old token from ending a sign-in allowed after it ([#393](https://github.com/notice-cx/Ntasks/issues/393)) ([488ae2f](https://github.com/notice-cx/Ntasks/commit/488ae2f082332383ba7df925ab5d808e152eb349))
* **api:** look for a repeated search word once ([#410](https://github.com/notice-cx/Ntasks/issues/410)) ([d86155a](https://github.com/notice-cx/Ntasks/commit/d86155a9959f2606e2c5b8ec46f1747357b91c65))
* **api:** remove expired sign-in tokens from the database ([#405](https://github.com/notice-cx/Ntasks/issues/405)) ([1e93ee5](https://github.com/notice-cx/Ntasks/commit/1e93ee531e2fd7216b0cef0b7b2fedf2c7b8cd44))
* fill one button on the task board and refuse a sign-out with two tokens ([#411](https://github.com/notice-cx/Ntasks/issues/411)) ([dff132f](https://github.com/notice-cx/Ntasks/commit/dff132ffb1778723c24026f4d07f63b5e00947ac))
* keep a task at Not pushed when only another commit was pushed ([#409](https://github.com/notice-cx/Ntasks/issues/409)) ([a29e593](https://github.com/notice-cx/Ntasks/commit/a29e5931a4146a78e813583effb994da16adf70c))
* keep approval retries with the original account and prevent delayed merges ([#396](https://github.com/notice-cx/Ntasks/issues/396)) ([7ac011f](https://github.com/notice-cx/Ntasks/commit/7ac011fd01bc74338c7d2c2fe2329c1ac974c08c))
* preserve Markdown edits and make older agents reachable in Settings ([#399](https://github.com/notice-cx/Ntasks/issues/399)) ([d686dfc](https://github.com/notice-cx/Ntasks/commit/d686dfc3c1b2ba5b5546c0ac07c6cd19fd56f287))
* recover GitHub issues and comments by a unique write marker ([#397](https://github.com/notice-cx/Ntasks/issues/397)) ([58430b6](https://github.com/notice-cx/Ntasks/commit/58430b67e3b7937e593cea6d2ea4c40626c16fa1))
* track every merged commit when a large push deploys ([#398](https://github.com/notice-cx/Ntasks/issues/398)) ([c6e5958](https://github.com/notice-cx/Ntasks/commit/c6e5958766ff2dad7ff7fb3ea5c27e30ee094505))
* **ui:** keep an answer typed in a row when a reload fails ([#388](https://github.com/notice-cx/Ntasks/issues/388)) ([d42894c](https://github.com/notice-cx/Ntasks/commit/d42894c1b76fcc1e02f8ef907ecdfec2a7b17652))
* **ui:** say when a person has more agents than Settings lists ([#394](https://github.com/notice-cx/Ntasks/issues/394)) ([e09eb38](https://github.com/notice-cx/Ntasks/commit/e09eb3830a363ee74c0b0b86c0d588f1b2d9bd36))

## [0.9.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.8.0...ntasks-v0.9.0) (2026-12-25)


### Features

* refuse an edit made from an older copy of a task ([#381](https://github.com/notice-cx/Ntasks/issues/381)) ([1a8d0d4](https://github.com/notice-cx/Ntasks/commit/1a8d0d442bdb50fda8a04741b9509eaa421f9647))


### Bug Fixes

* **api:** count access requests against the key that sends them ([#386](https://github.com/notice-cx/Ntasks/issues/386)) ([8e9a417](https://github.com/notice-cx/Ntasks/commit/8e9a4172070722a38e8fbf7ebb0c36867dd2b51f))
* **ui:** keep a task page and its typed text when a reload fails ([#383](https://github.com/notice-cx/Ntasks/issues/383)) ([b21aa7b](https://github.com/notice-cx/Ntasks/commit/b21aa7b5badc9d0851dd64cffd1aaf7078632fb9))
* **ui:** keep a typed answer when Waiting for you fails to reload ([#384](https://github.com/notice-cx/Ntasks/issues/384)) ([4b7bded](https://github.com/notice-cx/Ntasks/commit/4b7bded49d0eaafaad4809171c8c4c5686080a50))
* **ui:** show a person's name on every page the host names them ([#385](https://github.com/notice-cx/Ntasks/issues/385)) ([c566afa](https://github.com/notice-cx/Ntasks/commit/c566afa7e1afa1e49d4b810ae6a6a9b5013f5ff8))

## [0.8.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.7.0...ntasks-v0.8.0) (2026-12-25)


### Features

* **api:** count same-day closes apart in the agent statistics' weekly velocity ([#361](https://github.com/notice-cx/Ntasks/issues/361)) ([3731805](https://github.com/notice-cx/Ntasks/commit/3731805997ec62a3375069975d16b28c1bc028c2))
* **api:** list an Area's repositories, and fix sign-in renewals and skipped releases ([#369](https://github.com/notice-cx/Ntasks/issues/369)) ([4446c41](https://github.com/notice-cx/Ntasks/commit/4446c41301ad7c4a2d3851be0884e8389af31249))
* **api:** require the assignment when an agent frees another's task ([#363](https://github.com/notice-cx/Ntasks/issues/363)) ([4e54109](https://github.com/notice-cx/Ntasks/commit/4e54109a29506f670e9c2a0c8a82ac105c7d764a))
* count waiting-for-you and parked tasks apart in Project progress ([#333](https://github.com/notice-cx/Ntasks/issues/333)) ([b50991b](https://github.com/notice-cx/Ntasks/commit/b50991b3c975e7cb36c51ac63e4c5edce128c637))
* **guide:** fix small findings in place and keep minor ones on a Small fixes list ([#354](https://github.com/notice-cx/Ntasks/issues/354)) ([1ba5a21](https://github.com/notice-cx/Ntasks/commit/1ba5a21b870448996251d05dfc46cc772f7dddf9))
* let a person set a request aside until a time of their choosing ([#346](https://github.com/notice-cx/Ntasks/issues/346)) ([9d075cf](https://github.com/notice-cx/Ntasks/commit/9d075cf6da1c9b8bbf19f8999b3524c03fde9252))
* let a place in Next end at a time and name the plan that set it ([#344](https://github.com/notice-cx/Ntasks/issues/344)) ([5f1cbfc](https://github.com/notice-cx/Ntasks/commit/5f1cbfc1a2859dd8ea2cf903813ab9430eccb97a))
* protect a new claim from an old session and let people ask an agent to pause ([#332](https://github.com/notice-cx/Ntasks/issues/332)) ([8ac27a7](https://github.com/notice-cx/Ntasks/commit/8ac27a78eda54b548105c72f23d91172e0d43be7))
* show an approval as part of the task it holds ([#357](https://github.com/notice-cx/Ntasks/issues/357)) ([5c0e9e2](https://github.com/notice-cx/Ntasks/commit/5c0e9e23bceeedcaf89a51f89758e4073f01f8f3))
* show real backlog progress on Recent activity ([#355](https://github.com/notice-cx/Ntasks/issues/355)) ([00ae74b](https://github.com/notice-cx/Ntasks/commit/00ae74b190f99c4a7c408fd8af764111f8d58a88))
* **spec:** add assignments and pause requests to the Shared Work Protocol ([#345](https://github.com/notice-cx/Ntasks/issues/345)) ([6629882](https://github.com/notice-cx/Ntasks/commit/662988200e01aeae98e2b30835ec707af9eaf367))
* start a new task from a Markdown template in the web app and API ([#373](https://github.com/notice-cx/Ntasks/issues/373)) ([921b0b1](https://github.com/notice-cx/Ntasks/commit/921b0b1ccc06cd53d92d508d9dd95ca348433ecb))
* **ui:** export the naming rule for agents and models ([#376](https://github.com/notice-cx/Ntasks/issues/376)) ([5c0c3c8](https://github.com/notice-cx/Ntasks/commit/5c0c3c8b66e941c44b6135ac04a9ec0f8b808c32))
* **ui:** fit each side of the Open tasks bars to its own days ([#359](https://github.com/notice-cx/Ntasks/issues/359)) ([83b85c3](https://github.com/notice-cx/Ntasks/commit/83b85c324fd2d61f9a7001c4a3b521fa886d6862))
* **ui:** let a host name Home and fill one-item Area rows ([#334](https://github.com/notice-cx/Ntasks/issues/334)) ([c45a877](https://github.com/notice-cx/Ntasks/commit/c45a87730752dbd410da148a3e136a656b6891d8))
* **ui:** let a host open each decision before offering quick answers ([#339](https://github.com/notice-cx/Ntasks/issues/339)) ([71c5483](https://github.com/notice-cx/Ntasks/commit/71c5483a6053318d9408d50208261af98f6ee40f))
* **ui:** show Recent activity's numbers as chips and draw taller bars ([#358](https://github.com/notice-cx/Ntasks/issues/358)) ([5c5cd51](https://github.com/notice-cx/Ntasks/commit/5c5cd519eed469a1b48f2ae724f8608a1c1e13cd))


### Bug Fixes

* **api:** advertise token renewal to MCP clients ([#325](https://github.com/notice-cx/Ntasks/issues/325)) ([e9b9229](https://github.com/notice-cx/Ntasks/commit/e9b9229909bddfb6b5c62b632836f8be1b82863d))
* **api:** keep renewal working after a renewal for fewer scopes ([#342](https://github.com/notice-cx/Ntasks/issues/342)) ([8a78795](https://github.com/notice-cx/Ntasks/commit/8a78795e3df1035333fc1881bdcbf76b1e1ea9d0))
* **api:** move shipped tasks out of Waiting to ship when GitHub signals first ([#347](https://github.com/notice-cx/Ntasks/issues/347)) ([f3ffabd](https://github.com/notice-cx/Ntasks/commit/f3ffabd63fe75306228cd07feec5791035334db4))
* **api:** record each pull request's own merge commit when one push lands several ([#375](https://github.com/notice-cx/Ntasks/issues/375)) ([bbba750](https://github.com/notice-cx/Ntasks/commit/bbba750dfa7e386ef6ebe41638b91b0225f8434e))
* **api:** report unavailable sign-in checks without challenging valid credentials ([#319](https://github.com/notice-cx/Ntasks/issues/319)) ([8a9f3a1](https://github.com/notice-cx/Ntasks/commit/8a9f3a1d466f84230f93d7488e3975f1e1e858cc))
* **api:** return parked tasks on their date and close Projects with only parked work ([#336](https://github.com/notice-cx/Ntasks/issues/336)) ([1f0aede](https://github.com/notice-cx/Ntasks/commit/1f0aedea254bdf8dae2affc0363a98a8664d823f))
* **api:** say a plain comment works on a task nobody holds ([#353](https://github.com/notice-cx/Ntasks/issues/353)) ([a99481a](https://github.com/notice-cx/Ntasks/commit/a99481acd6327db3fea13c1650620e25f3b5d583))
* **api:** tell GitHub an approval's answer again after an interruption ([#372](https://github.com/notice-cx/Ntasks/issues/372)) ([0970d90](https://github.com/notice-cx/Ntasks/commit/0970d90d9577e888499d6bd03b69b244afd1221c))
* open every link to a task on that task, ready to answer ([#366](https://github.com/notice-cx/Ntasks/issues/366)) ([f19642f](https://github.com/notice-cx/Ntasks/commit/f19642fc804acada000c27581c398c58035fa982))
* record an epic's real result and finish half-made GitHub adapter writes ([#371](https://github.com/notice-cx/Ntasks/issues/371)) ([ddb2745](https://github.com/notice-cx/Ntasks/commit/ddb27457644cc73bbe09cee9f68fe9f7dc3a74c9))
* require an explicit decision when an agent relays an approval ([#335](https://github.com/notice-cx/Ntasks/issues/335)) ([b2bf150](https://github.com/notice-cx/Ntasks/commit/b2bf150a2de22cd045510f574f56c6dc3b9dc905))
* tell agents to name an approval's decision in the guide, protocol and refusals ([#343](https://github.com/notice-cx/Ntasks/issues/343)) ([0c26fa8](https://github.com/notice-cx/Ntasks/commit/0c26fa803a0da032569f8bb7da3e90397eae4123))
* **ui:** keep a task's approval on a board filtered by the task's custom field ([#360](https://github.com/notice-cx/Ntasks/issues/360)) ([f7dfa2f](https://github.com/notice-cx/Ntasks/commit/f7dfa2f09adac4546cc1f021aea2e0c29b6da5a3))
* **ui:** keep answers, offline changes and task links in their workspace ([#368](https://github.com/notice-cx/Ntasks/issues/368)) ([b3cdbd1](https://github.com/notice-cx/Ntasks/commit/b3cdbd1bcdbe3d910f1ec226ce4de3ca769ef610))
* **ui:** match the parked list and Home phase marks to Project progress ([#337](https://github.com/notice-cx/Ntasks/issues/337)) ([32debb2](https://github.com/notice-cx/Ntasks/commit/32debb2b56dad916196cc91e31f27e6ff73a0ff5))
* **ui:** pair a filtered board's request only while its task lists it ([#362](https://github.com/notice-cx/Ntasks/issues/362)) ([f498351](https://github.com/notice-cx/Ntasks/commit/f498351048e429e5654d000da10d642bc8d6d05e))
* **ui:** say "1 older task" and "1 open task" on Recent activity ([#356](https://github.com/notice-cx/Ntasks/issues/356)) ([5a81682](https://github.com/notice-cx/Ntasks/commit/5a8168218f37ee1a316aca6936147e750372a77b))

## [0.7.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.6.0...ntasks-v0.7.0) (2026-12-14)


### Features

* keep agent handoffs tied to independent checks ([#306](https://github.com/notice-cx/Ntasks/issues/306)) ([65e2997](https://github.com/notice-cx/Ntasks/commit/65e2997984e444d30fe2308a01185c5d71f2b83b))
* **web:** put task status and decisions before work details ([#309](https://github.com/notice-cx/Ntasks/issues/309)) ([3c941e7](https://github.com/notice-cx/Ntasks/commit/3c941e7d0345e2c7d89616f6c5cec0371d6cfbf0))


### Bug Fixes

* **ui:** color measured results by whether they meet the goal ([#313](https://github.com/notice-cx/Ntasks/issues/313)) ([e472fdd](https://github.com/notice-cx/Ntasks/commit/e472fdd654a04c4fe401af768ab880fb10e782a9))
* **ui:** keep embedded sample boards separate from saved workspaces ([#312](https://github.com/notice-cx/Ntasks/issues/312)) ([d09cd67](https://github.com/notice-cx/Ntasks/commit/d09cd671cb805e95a62e065be0eab45c8d327854))

## [0.6.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.5.0...ntasks-v0.6.0) (2026-12-13)


### Features

* **api:** review shared rules and record connected tool reports ([#285](https://github.com/notice-cx/Ntasks/issues/285)) ([45216c9](https://github.com/notice-cx/Ntasks/commit/45216c9701ca49b18c0679c1759288a5e7183d54))
* connect agent tools and public guides to the planning model ([#265](https://github.com/notice-cx/Ntasks/issues/265)) ([f7282cf](https://github.com/notice-cx/Ntasks/commit/f7282cfa17c83af6b4391e9e4b63d53b629f9ba7))
* connect measured Goals and phased Projects to agent work ([#263](https://github.com/notice-cx/Ntasks/issues/263)) ([4a248fc](https://github.com/notice-cx/Ntasks/commit/4a248fcb52f6daa60c21d69fb3ba290796b65c3a))
* coordinate agent maintenance and shared approvals within Areas ([#267](https://github.com/notice-cx/Ntasks/issues/267)) ([794e460](https://github.com/notice-cx/Ntasks/commit/794e46061b909409e25b7403a46f2f015a0f3f5e))
* help agents organize and track each deliverable ([#270](https://github.com/notice-cx/Ntasks/issues/270)) ([62d24a6](https://github.com/notice-cx/Ntasks/commit/62d24a6ffc50ef21ded2f1193f2d4a0639277433))
* keep required follow-ups in the task hierarchy ([#291](https://github.com/notice-cx/Ntasks/issues/291)) ([be16aa4](https://github.com/notice-cx/Ntasks/commit/be16aa4f6f92ba27e38af782b4cb4aef57b839b1))
* let people extend agent access to current and future Areas ([#282](https://github.com/notice-cx/Ntasks/issues/282)) ([3ee3fe0](https://github.com/notice-cx/Ntasks/commit/3ee3fe051045e5125193757f8ee7298a6a98f158))
* migrate workspace containers and permissions to Areas ([#261](https://github.com/notice-cx/Ntasks/issues/261)) ([678a112](https://github.com/notice-cx/Ntasks/commit/678a1127f73532145618fe89289102a022f2cbe9))
* open the workspace to decisions, progress and agent evidence ([#264](https://github.com/notice-cx/Ntasks/issues/264)) ([1a59aa5](https://github.com/notice-cx/Ntasks/commit/1a59aa50d6906a09d757a314eacc5389628dae35))
* show completed work in order and verify Project outcomes ([#275](https://github.com/notice-cx/Ntasks/issues/275)) ([0930f5d](https://github.com/notice-cx/Ntasks/commit/0930f5da83580fd881b4409fb52eab270bb89f39))
* show how agent teams work and clarify access controls ([#272](https://github.com/notice-cx/Ntasks/issues/272)) ([9f93592](https://github.com/notice-cx/Ntasks/commit/9f9359258b56161bb775c444732ab37ebec34f84))
* show project progress and verify outcomes before closure ([#271](https://github.com/notice-cx/Ntasks/issues/271)) ([0a06ca6](https://github.com/notice-cx/Ntasks/commit/0a06ca6e7d99fa31e6a373ae5318f3dc83ef3749))
* **site:** refresh the Ntasks tour and Yosemite hero ([#299](https://github.com/notice-cx/Ntasks/issues/299)) ([44a4d31](https://github.com/notice-cx/Ntasks/commit/44a4d312ea6b5a9253f89f8de1dd55cefb130290))
* support Areas across clients and agent consent ([#262](https://github.com/notice-cx/Ntasks/issues/262)) ([cff12ed](https://github.com/notice-cx/Ntasks/commit/cff12ed5bc0be03ff902dc1a3320216decd2d5dd))
* **ui:** connect Home and Area goals to project progress and approvals ([#295](https://github.com/notice-cx/Ntasks/issues/295)) ([3c1f063](https://github.com/notice-cx/Ntasks/commit/3c1f063d156da4b46d2ce2786122f3fac1c10a3f))
* **ui:** make Add to Next the primary task action ([#249](https://github.com/notice-cx/Ntasks/issues/249)) ([614f57c](https://github.com/notice-cx/Ntasks/commit/614f57c6c99e1fe6742f10a7c6d1d92c1f20c680))
* **ui:** put blockers and the effect of each answer before task controls ([#296](https://github.com/notice-cx/Ntasks/issues/296)) ([89368c5](https://github.com/notice-cx/Ntasks/commit/89368c5ce49f7c4bc2d0482f6593831b0d11faf7))
* **ui:** show delivery evidence and rule reports where people review results ([#294](https://github.com/notice-cx/Ntasks/issues/294)) ([8759d54](https://github.com/notice-cx/Ntasks/commit/8759d5407e508147d1cbb6ce4b928d40c2c64933))
* **web:** add shared rule drafts and reviewed briefs ([#284](https://github.com/notice-cx/Ntasks/issues/284)) ([a36bcf0](https://github.com/notice-cx/Ntasks/commit/a36bcf0ff1a36eec7dbefb5c9f32c2d252ef71b6))


### Bug Fixes

* **api:** prevent new tasks from using another Area’s prefix ([#289](https://github.com/notice-cx/Ntasks/issues/289)) ([d7252c3](https://github.com/notice-cx/Ntasks/commit/d7252c37de4fd3da2271f05ceb7f210781dbda08))
* check Project brief structure and tie completion claims to evidence ([#278](https://github.com/notice-cx/Ntasks/issues/278)) ([1c6a738](https://github.com/notice-cx/Ntasks/commit/1c6a73876162adcc3a045a4664b1f92e8e4b6e66))
* distinguish epics in Area and Goal task lists ([#281](https://github.com/notice-cx/Ntasks/issues/281)) ([7535c71](https://github.com/notice-cx/Ntasks/commit/7535c716f0b891c014f7546477f9f62802345d88))
* find and reconcile closed approval conflicts during maintenance ([#280](https://github.com/notice-cx/Ntasks/issues/280)) ([f7142b9](https://github.com/notice-cx/Ntasks/commit/f7142b9522fa26aa47c287600ba02629a993370c))
* finish Projects with their tasks and group completed work ([#276](https://github.com/notice-cx/Ntasks/issues/276)) ([12d7aec](https://github.com/notice-cx/Ntasks/commit/12d7aecb5fff49dae955200cfcbe296500de91a5))
* keep confirmed answers when navigating between requests ([#273](https://github.com/notice-cx/Ntasks/issues/273)) ([a293d2c](https://github.com/notice-cx/Ntasks/commit/a293d2c90381e58de13fc094857f915c04f0d8b5))
* keep owner decisions in the work agents verify ([#279](https://github.com/notice-cx/Ntasks/issues/279)) ([b11908f](https://github.com/notice-cx/Ntasks/commit/b11908fbc40e26def563d37c46630cb154b2d551))
* preserve Project outcomes during edits and moves ([#277](https://github.com/notice-cx/Ntasks/issues/277)) ([6b89729](https://github.com/notice-cx/Ntasks/commit/6b897296a72a5670ff72a22ea79b391314290855))
* **ui:** keep task writes working on private HTTP ([#251](https://github.com/notice-cx/Ntasks/issues/251)) ([32db1b0](https://github.com/notice-cx/Ntasks/commit/32db1b068d6b79b924557d6b91151b235543428d))
* **ui:** make task rows tappable across their full width on mobile ([#250](https://github.com/notice-cx/Ntasks/issues/250)) ([502aa29](https://github.com/notice-cx/Ntasks/commit/502aa29fa6c611c88cb5f54e5787b57a29fa77bc))
* **ui:** make tasks waiting for you easy to mark done ([#243](https://github.com/notice-cx/Ntasks/issues/243)) ([5ff8aaa](https://github.com/notice-cx/Ntasks/commit/5ff8aaa38298608af149f16706d9bb04ccf4b02a))
* **ui:** use the Codex icon for ChatGPT ([#248](https://github.com/notice-cx/Ntasks/issues/248)) ([b257809](https://github.com/notice-cx/Ntasks/commit/b25780924008a8e7ba8be331e70bd163154f84c2))

## [0.5.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.4.0...ntasks-v0.5.0) (2026-11-13)


### Features

* **access:** a service credential registers its own connected app ([#149](https://github.com/notice-cx/Ntasks/issues/149)) ([36fca80](https://github.com/notice-cx/Ntasks/commit/36fca80c055946e64777c9e62b16b60dba8ef7b9))
* **access:** sign in to a connected app at a home-network http address ([#154](https://github.com/notice-cx/Ntasks/issues/154)) ([2f94007](https://github.com/notice-cx/Ntasks/commit/2f9400738b70285c58eea688220fb7ddc9f39091))
* add a Next queue for agent work ([#229](https://github.com/notice-cx/Ntasks/issues/229)) ([b0dfb29](https://github.com/notice-cx/Ntasks/commit/b0dfb29582a6ef64237035507b641b49db6872e6))
* add and remove links between tasks over HTTP and on the task page ([#178](https://github.com/notice-cx/Ntasks/issues/178)) ([52aae66](https://github.com/notice-cx/Ntasks/commit/52aae66de40cb75445dd94e99e790d16d0f7c2c0))
* **api:** an approval turns on its pull request's auto-merge and posts each answer on it ([#193](https://github.com/notice-cx/Ntasks/issues/193)) ([147f482](https://github.com/notice-cx/Ntasks/commit/147f482c25400f529935ba3e071e5bb1fb8aabf7))
* **api:** close work in progress whose merge event Ntasks missed ([#179](https://github.com/notice-cx/Ntasks/issues/179)) ([b2dd6aa](https://github.com/notice-cx/Ntasks/commit/b2dd6aa5aec0d6f10d6fb5fe378de3fb7de19066))
* **api:** count changes shipped by model and stop ranking agents ([#171](https://github.com/notice-cx/Ntasks/issues/171)) ([ef347ff](https://github.com/notice-cx/Ntasks/commit/ef347ff0fdb77766dc1516c2b7531cadb5b42afa))
* **api:** flag open tasks whose text names a task that was dropped ([#200](https://github.com/notice-cx/Ntasks/issues/200)) ([cba1e20](https://github.com/notice-cx/Ntasks/commit/cba1e2092283fed39fd7954cddddc0af82e6c043))
* **api:** list tasks by the helper or session that changed them, and carry test runs ([#182](https://github.com/notice-cx/Ntasks/issues/182)) ([de4cae1](https://github.com/notice-cx/Ntasks/commit/de4cae1106f48e9499d93ef704c270ba5c6ff69a))
* **api:** move pushed work to merged, and its deploy to live ([#192](https://github.com/notice-cx/Ntasks/issues/192)) ([6a7cd0e](https://github.com/notice-cx/Ntasks/commit/6a7cd0e7f961664e0ad85e42ed57cb6c6e1cc072))
* **api:** name the D1 migrations a deploy skipped instead of failing blindly ([#168](https://github.com/notice-cx/Ntasks/issues/168)) ([8217a2c](https://github.com/notice-cx/Ntasks/commit/8217a2cd2d30f124ec06ab50c310996ac15c2f35))
* **cli:** warn before an installed ntasks deploys an older release ([#169](https://github.com/notice-cx/Ntasks/issues/169)) ([577fb19](https://github.com/notice-cx/Ntasks/commit/577fb19af5c252062a94a749a1c17deaa989b1a6))
* close an epic in the same write as its last open task ([#146](https://github.com/notice-cx/Ntasks/issues/146)) ([c1ed204](https://github.com/notice-cx/Ntasks/commit/c1ed20431aa1d2d95cdf6fafbbe3831b77ce158d))
* let a person mark an approval as done by them, not approved ([#187](https://github.com/notice-cx/Ntasks/issues/187)) ([1ef208e](https://github.com/notice-cx/Ntasks/commit/1ef208e938745cf83ae75d12ea1e941d0bdb6ccd))
* let a repository's merges count as live when it has no deploy ([#208](https://github.com/notice-cx/Ntasks/issues/208)) ([e45d100](https://github.com/notice-cx/Ntasks/commit/e45d100209efb5b2e1425f43d0d8cd803649ea3f))
* manage projects and their site icons from a Settings page in tabs ([#153](https://github.com/notice-cx/Ntasks/issues/153)) ([4d4da75](https://github.com/notice-cx/Ntasks/commit/4d4da758b34bd0e5abd8406b84e3181ac64ad817))
* mark a closed task live by hand, for a release no signal reports ([#210](https://github.com/notice-cx/Ntasks/issues/210)) ([696e084](https://github.com/notice-cx/Ntasks/commit/696e0844ed630669d10ce4b2b24dbc53ea0cfe26))
* **mcp:** add a template for tickable owner requests ([#237](https://github.com/notice-cx/Ntasks/issues/237)) ([5dd269c](https://github.com/notice-cx/Ntasks/commit/5dd269c6ee697ae447bf2c561b145d60b73e495f))
* **mcp:** let create_task open an approval with its own title ([#174](https://github.com/notice-cx/Ntasks/issues/174)) ([c8d3d22](https://github.com/notice-cx/Ntasks/commit/c8d3d2271617c3161bfe725e070bc4124c810456))
* move tasks to another epic or project, keeping their history and links ([#186](https://github.com/notice-cx/Ntasks/issues/186)) ([d90b91f](https://github.com/notice-cx/Ntasks/commit/d90b91f10ee155067a05b477782d84cd31193ff1))
* name the dropped tasks an open task relies on ([#177](https://github.com/notice-cx/Ntasks/issues/177)) ([089bf82](https://github.com/notice-cx/Ntasks/commit/089bf82659661a724af4ee61e73658600a2f7dc1))
* serve the writing guide and task templates through MCP ([#227](https://github.com/notice-cx/Ntasks/issues/227)) ([c83101d](https://github.com/notice-cx/Ntasks/commit/c83101d7837de7043474fa96737141d14ed29620))
* show a short summary for detailed task comments ([#236](https://github.com/notice-cx/Ntasks/issues/236)) ([7388d51](https://github.com/notice-cx/Ntasks/commit/7388d51bd7c736c56f84728d4fb2ba3d77640677))
* **ui:** give projects their own overview ([#233](https://github.com/notice-cx/Ntasks/issues/233)) ([b755033](https://github.com/notice-cx/Ntasks/commit/b7550330b42139f0a882b02d5d1b27f4989bec0f))
* **ui:** let a deployment admin create another workspace from the workspace menu ([#160](https://github.com/notice-cx/Ntasks/issues/160)) ([be45260](https://github.com/notice-cx/Ntasks/commit/be45260a9df94f2e47a3a237f1d22a4bccb2f190))
* **ui:** list only the custom fields a task holds, with Add field for the rest ([#172](https://github.com/notice-cx/Ntasks/issues/172)) ([c04f7e8](https://github.com/notice-cx/Ntasks/commit/c04f7e8e4e284a140e6a9ed920bf005bd22daf47))
* **ui:** M, A, P and Z claim, assign, prioritise and park the task in view ([#183](https://github.com/notice-cx/Ntasks/issues/183)) ([9e73b14](https://github.com/notice-cx/Ntasks/commit/9e73b14506f4cdcd24b5aa501a9202e0a20de500))
* **ui:** make and revoke service credentials on a Services tab in Settings ([#170](https://github.com/notice-cx/Ntasks/issues/170)) ([8217778](https://github.com/notice-cx/Ntasks/commit/82177788aa7ac9e1f914a727f7190c06ab6160f0))
* **ui:** show delivery in the task breadcrumb bar ([#240](https://github.com/notice-cx/Ntasks/issues/240)) ([05d9948](https://github.com/notice-cx/Ntasks/commit/05d99488dbf674f7bdd2165a796a0f6b9a7b1b64))
* **ui:** show who filed a task, with their avatar, on its page ([#159](https://github.com/notice-cx/Ntasks/issues/159)) ([ca605b2](https://github.com/notice-cx/Ntasks/commit/ca605b254de25c2d274694831a2421a84ae47968))
* **ui:** tint task and epic headers by status ([#238](https://github.com/notice-cx/Ntasks/issues/238)) ([1aa9901](https://github.com/notice-cx/Ntasks/commit/1aa9901c6fb0055e0b72d19b36088bdfd77f4772))
* **ui:** tint task rows and Live cards by status ([#241](https://github.com/notice-cx/Ntasks/issues/241)) ([2bd70eb](https://github.com/notice-cx/Ntasks/commit/2bd70eb80f529a2237354da031dd482301d92545))
* **web:** join Built and Merged into one Waiting to ship column ([#191](https://github.com/notice-cx/Ntasks/issues/191)) ([81345ae](https://github.com/notice-cx/Ntasks/commit/81345aeeb7fe2208cffd684e0fc34751d577219c))
* **web:** lead a Live card with its project's icon, and show its holder as an icon ([#196](https://github.com/notice-cx/Ntasks/issues/196)) ([e86fb15](https://github.com/notice-cx/Ntasks/commit/e86fb1534c2a6c136cb8950e63909d0a9d8ee7d0))
* **web:** let a person decline an approval ([#219](https://github.com/notice-cx/Ntasks/issues/219)) ([a73db1b](https://github.com/notice-cx/Ntasks/commit/a73db1b6a7f52faa2ae0d1d724b201af94310c9f))
* **web:** let a person hide the sidebar to give pages the full width ([#209](https://github.com/notice-cx/Ntasks/issues/209)) ([40d3fa9](https://github.com/notice-cx/Ntasks/commit/40d3fa9e374f1d322b5ba7dd476ed55e6dc3b422))
* **web:** let people finish requests without ticking every step ([#226](https://github.com/notice-cx/Ntasks/issues/226)) ([b34071e](https://github.com/notice-cx/Ntasks/commit/b34071e3c617b31b632e67a8d24cde29260b3604))
* **web:** open the Live page on an animated board of delivery stages ([#188](https://github.com/notice-cx/Ntasks/issues/188)) ([cf80025](https://github.com/notice-cx/Ntasks/commit/cf800255bc10adfa36782386bdee15925ef6b31a))
* **web:** show a Live column's hidden cards, and pick 24 hours or 7 days ([#202](https://github.com/notice-cx/Ntasks/issues/202)) ([70c1a26](https://github.com/notice-cx/Ntasks/commit/70c1a26af20e74bb0bbade8a571e7cbe034d6695))
* **web:** show open pull requests in Waiting to ship ([#228](https://github.com/notice-cx/Ntasks/issues/228)) ([776e95d](https://github.com/notice-cx/Ntasks/commit/776e95dc7aa10f05d93d73d9669740639ef2ef90))
* **web:** show the dropped tasks a task relies on, on its row and page ([#201](https://github.com/notice-cx/Ntasks/issues/201)) ([912cb0b](https://github.com/notice-cx/Ntasks/commit/912cb0b7ce52a8c1a47c5938da6994a7d9942d56))
* **web:** show who changed a card and how on the Live board ([#189](https://github.com/notice-cx/Ntasks/issues/189)) ([08a66a6](https://github.com/notice-cx/Ntasks/commit/08a66a60365160035eebefa49cb6fdf5e358d845))


### Bug Fixes

* **api:** allow pull request links on requests to do steps ([#213](https://github.com/notice-cx/Ntasks/issues/213)) ([cf3590e](https://github.com/notice-cx/Ntasks/commit/cf3590e9210d717e531b5b15dcac12d24f995726))
* **api:** answer service credential refusals with detail and field ([#157](https://github.com/notice-cx/Ntasks/issues/157)) ([e85ed0d](https://github.com/notice-cx/Ntasks/commit/e85ed0dbce9dbb10e83601e2d696ef3e8da75f92))
* **api:** keep a website's SVG icon for its project, made safe and sandboxed ([#184](https://github.com/notice-cx/Ntasks/issues/184)) ([97c690a](https://github.com/notice-cx/Ntasks/commit/97c690a5372e9172a003c624eaf2bb78117d2f7d))
* **api:** keep asking GitHub about a deploy after six missed reads ([#198](https://github.com/notice-cx/Ntasks/issues/198)) ([658b80c](https://github.com/notice-cx/Ntasks/commit/658b80cad4180ad8c24e8c819d07a1b0b02b02f2))
* **api:** keep commented tasks and removed links right in a drop's named links ([#205](https://github.com/notice-cx/Ntasks/issues/205)) ([081fadb](https://github.com/notice-cx/Ntasks/commit/081fadbc79a58a8a16ce6797738dbb54666522c7))
* **api:** keep unassigned tasks out of in-progress status ([#212](https://github.com/notice-cx/Ntasks/issues/212)) ([2c2a1e3](https://github.com/notice-cx/Ntasks/commit/2c2a1e3ee9a7cb18b27e0ff21e52d7f8bccc00a1))
* **api:** let the GitHub check move pushed tasks to live ([#199](https://github.com/notice-cx/Ntasks/issues/199)) ([4b02bb3](https://github.com/notice-cx/Ntasks/commit/4b02bb32ee821d6954fe7f1ed27278b334e3bb13))
* **api:** list a workspace's live service credentials before revoked ones ([#195](https://github.com/notice-cx/Ntasks/issues/195)) ([29b3e51](https://github.com/notice-cx/Ntasks/commit/29b3e51908156a4cbc67aa6c0884e220bce4db7d))
* **api:** mark replayed HTTP write responses ([#218](https://github.com/notice-cx/Ntasks/issues/218)) ([2abf477](https://github.com/notice-cx/Ntasks/commit/2abf47742ed446386d337905775beea1c8ac0ad0))
* **api:** move a merge to Live only once every deploy check on its commit passed ([#175](https://github.com/notice-cx/Ntasks/issues/175)) ([9f66920](https://github.com/notice-cx/Ntasks/commit/9f669208ba6626387ae31e3cf49b3cea870484b3))
* **api:** move a task to merged when it closes with a commit already pushed ([#203](https://github.com/notice-cx/Ntasks/issues/203)) ([84d0711](https://github.com/notice-cx/Ntasks/commit/84d07114a7c51bbd387f077fadee94ffb5851a2e))
* **api:** read at most 10 task stores per request on the agent approval page ([#176](https://github.com/notice-cx/Ntasks/issues/176)) ([966ee19](https://github.com/notice-cx/Ntasks/commit/966ee1983bafcdc7d13a9f906b20cbabb59c670f))
* **api:** record a person named like an agent as person:&lt;name&gt; ([#194](https://github.com/notice-cx/Ntasks/issues/194)) ([731c5db](https://github.com/notice-cx/Ntasks/commit/731c5dbf845ebd868f87e24ef8d26293fa47ea77))
* **api:** record two people with the same GitHub name under different actors ([#181](https://github.com/notice-cx/Ntasks/issues/181)) ([9e33142](https://github.com/notice-cx/Ntasks/commit/9e33142e7d2e65df343825f066f756db25cf511f))
* **api:** recover deployments missed by the GitHub check ([#220](https://github.com/notice-cx/Ntasks/issues/220)) ([02816e0](https://github.com/notice-cx/Ntasks/commit/02816e01da496bd06c3808bc4fda922c9916b11d))
* **api:** resolve former task ids in HTTP write bodies ([#215](https://github.com/notice-cx/Ntasks/issues/215)) ([4eeffbc](https://github.com/notice-cx/Ntasks/commit/4eeffbcef8224d1bafac16478e11fefedb37da78))
* **api:** settle an epic when its companion write is a comment ([#217](https://github.com/notice-cx/Ntasks/issues/217)) ([7c2adc4](https://github.com/notice-cx/Ntasks/commit/7c2adc4bebefe4bd9aef0d5d3c0c8cf7ce413ac3))
* ask a person while the task above their decision waits ([#164](https://github.com/notice-cx/Ntasks/issues/164)) ([ac45817](https://github.com/notice-cx/Ntasks/commit/ac458178841fcd43fa63b1565028f635d230f415))
* **mcp:** give the lint, the guide and reconcile_task the same rules ([#165](https://github.com/notice-cx/Ntasks/issues/165)) ([ddc27fe](https://github.com/notice-cx/Ntasks/commit/ddc27fef20aa37e8557d97a06fd01e48e9ae48c7))
* show a project's dark-mode icon when Ntasks is dark ([#190](https://github.com/notice-cx/Ntasks/issues/190)) ([fa8cc3f](https://github.com/notice-cx/Ntasks/commit/fa8cc3f3340579452417d4d22c400cfd5358c65e))
* **ui:** fit every page on a phone screen with no sideways scroll ([#155](https://github.com/notice-cx/Ntasks/issues/155)) ([c500c82](https://github.com/notice-cx/Ntasks/commit/c500c820df2db63f06b09aa32eb4364966702a51))
* **ui:** give project pages top-level URLs ([#235](https://github.com/notice-cx/Ntasks/issues/235)) ([e86a47e](https://github.com/notice-cx/Ntasks/commit/e86a47eb241b6577115a156cf09a5c409b795b4c))
* **ui:** leave the main landmark to the host page in sheet mode ([#150](https://github.com/notice-cx/Ntasks/issues/150)) ([74664b4](https://github.com/notice-cx/Ntasks/commit/74664b4130008e20de2460629f9c2c18fbf41a5f))
* **ui:** remove closed sibling tasks from task pages ([#234](https://github.com/notice-cx/Ntasks/issues/234)) ([d37c20a](https://github.com/notice-cx/Ntasks/commit/d37c20a2dcc22028eb36689324147a7368e65e0b))
* **ui:** tint the breadcrumb bar and simplify task details ([#239](https://github.com/notice-cx/Ntasks/issues/239)) ([3491107](https://github.com/notice-cx/Ntasks/commit/3491107da0c79925aca7559616aa629b26673224))
* **web:** show sign-in when an embedded host has no token ([#211](https://github.com/notice-cx/Ntasks/issues/211)) ([8b6c95a](https://github.com/notice-cx/Ntasks/commit/8b6c95aae456550a12ed1326e583076300b86e06))


### Performance Improvements

* keep the web app's board in memory when its tasks carry many long links ([#167](https://github.com/notice-cx/Ntasks/issues/167)) ([0e71dae](https://github.com/notice-cx/Ntasks/commit/0e71daec45bcf48c47deffb29489a3c23135e67d))
* **ui:** draw a re-sorted board's first screen within 50 ms at 4x ([#204](https://github.com/notice-cx/Ntasks/issues/204)) ([075dce4](https://github.com/notice-cx/Ntasks/commit/075dce4eea78e96cc6c3dab3fae77c3ebcf97e8a))
* **ui:** redraw the board faster when its view or sort changes ([#180](https://github.com/notice-cx/Ntasks/issues/180)) ([dd255d0](https://github.com/notice-cx/Ntasks/commit/dd255d0d13b7586b04d6a71b4e5ebd9abeaeaf9c))

## [0.4.0](https://github.com/notice-cx/Ntasks/compare/ntasks-v0.3.0...ntasks-v0.4.0) (2026-11-10)


### Features

* show each agent under one name and each model by its name ([afad0eb](https://github.com/notice-cx/Ntasks/commit/afad0eb2b7b963a7de5d10cf31ce8d9e57a1ce2c))
* **ui:** let a host keep the sidebar behind its Sidebar button ([a4fbe1b](https://github.com/notice-cx/Ntasks/commit/a4fbe1b2a4b73f1dd930d729883e3242a2fe57ca))
* **ui:** let a host keep the sidebar behind its Sidebar button ([7204792](https://github.com/notice-cx/Ntasks/commit/720479287d118ab52c59ee284773156c6b9fd3aa))


### Bug Fixes

* **api:** move a merged task to live when a deploy shipped it unnamed ([0caf9c5](https://github.com/notice-cx/Ntasks/commit/0caf9c5f32f4572889e585410fa9d2198c65afda))
* **api:** record a pick's choice.note as absent or a string in version 1 ([270fc02](https://github.com/notice-cx/Ntasks/commit/270fc02c6f18a83d70c76cdaf3094d62cd41f959))
* **api:** record a pick's choice.note as absent or a string in version 1 ([7012aab](https://github.com/notice-cx/Ntasks/commit/7012aabdb8adfffa5bc67bddf19231914dc41fef))

## [0.3.0](https://github.com/notice-cx/Ntasks/compare/v0.2.0...v0.3.0) (2026-11-10)


### Features

* a Time zone setting in Settings, saved with the account (one new database column) ([664c9fe](https://github.com/notice-cx/Ntasks/commit/664c9fe06767efeb2e19bec107df3fcd39951b5c))
* a Time zone setting in Settings, saved with the person's account ([25a4e6b](https://github.com/notice-cx/Ntasks/commit/25a4e6bc1c3681169b1dc86a96456c8cfa752466))
* add the Productivity page, a feed of each day's wins ([ae72a25](https://github.com/notice-cx/Ntasks/commit/ae72a255a2706c88056ab63fb8f82e9efef7683a))
* **api:** ask GitHub whether waiting work already merged ([9b9552f](https://github.com/notice-cx/Ntasks/commit/9b9552febcf2de1d40e75277819221737bf20243))
* **api:** close a task in progress when GitHub reports its pull request merged ([f9f2d57](https://github.com/notice-cx/Ntasks/commit/f9f2d575a236cf3468bd118b6677b5453297ab47))
* **api:** close a task in progress when GitHub reports its pull request merged ([c63c540](https://github.com/notice-cx/Ntasks/commit/c63c540cfd51c1fbda151a8e64940e7cba7a3ed3))
* **api:** count each day's open, created and closed tasks for a burn-down ([a7c4bac](https://github.com/notice-cx/Ntasks/commit/a7c4bac45a5f368d6649c9142c76632b5cd3bbcb))
* **api:** list tasks in progress as active, quiet or stalled ([33cd751](https://github.com/notice-cx/Ntasks/commit/33cd7518b9f0037ad3ba4bfaf8adf3e263293894))
* **api:** list tasks in progress as active, quiet or stalled ([2e41345](https://github.com/notice-cx/Ntasks/commit/2e41345208dbaba6ff624e804ceda7911f0dd4da))
* **api:** say which files work touches and which PR merges first ([337bc58](https://github.com/notice-cx/Ntasks/commit/337bc5883df30bf04012acaa1ea3339d86877cad))
* show a burn-down of open tasks on the Productivity page ([721d6bf](https://github.com/notice-cx/Ntasks/commit/721d6bfc53461571668cbb357b01bd89840ad535))
* **site:** name the agents' activity filter in the two-loops showcase ([15595d1](https://github.com/notice-cx/Ntasks/commit/15595d1b958e761d4e18ccf0f3746631bad81123))
* **site:** name the agents' activity filter in the two-loops showcase ([e90f620](https://github.com/notice-cx/Ntasks/commit/e90f620a0bee02c53cad8558abe6021748753bc3))
* **site:** show the two loops, Built to Live and Active to Stalled ([c05a152](https://github.com/notice-cx/Ntasks/commit/c05a1527939cb5c5452fe7ed8991463c4a4ff6ee))
* **site:** show the two loops, Built to Live and Active to Stalled ([fa6c252](https://github.com/notice-cx/Ntasks/commit/fa6c252ce6fdfea23ee8ded8d973d8a451974e00))
* **spec:** define Active, Quiet and Stalled as protocol rules ([6189399](https://github.com/notice-cx/Ntasks/commit/6189399af778d339a072e70e910d37fff22bd7bb))
* **spec:** define Active, Quiet and Stalled as protocol rules ([cc77fd2](https://github.com/notice-cx/Ntasks/commit/cc77fd2f30c12d6bcadfcc7954f59b847e132758))
* **ui:** draw a burn-down of open tasks on the Productivity page ([837413e](https://github.com/notice-cx/Ntasks/commit/837413e8f9cd583e0ac15481e2180c6f37755d6a))


### Bug Fixes

* **api:** close nothing on a merge GitHub reports without its merge commit ([d82d2e4](https://github.com/notice-cx/Ntasks/commit/d82d2e436bcaad4660a47a5e5e6c7d6c9b96e279))
* **api:** count a deploy of a commit the merge queue landed as live ([ba77c9b](https://github.com/notice-cx/Ntasks/commit/ba77c9b6e4b6b9037edffb7f7af46e621b9d62e5))
* **api:** count a deploy of a commit the merge queue landed as live ([c995ea0](https://github.com/notice-cx/Ntasks/commit/c995ea0f4be65352aef791e42f171052d99d7bc9))
* **api:** count a merge queue build as a deploy only after the merge ([b30f21b](https://github.com/notice-cx/Ntasks/commit/b30f21be00401921da6c74db73a28e785bd1655b))
* **api:** list the API's versions when the script is started through a symbolic link ([0d1a38c](https://github.com/notice-cx/Ntasks/commit/0d1a38cedeaadd8e28a1ecac338dfec45d7fdda2))
* **api:** record GitHub's merge time when the merge check finds a merge ([901636a](https://github.com/notice-cx/Ntasks/commit/901636a50b212284ddf7f35d146e9499b21d1baf))
* **api:** record when GitHub merged, not when Ntasks heard of it ([c6a81ca](https://github.com/notice-cx/Ntasks/commit/c6a81ca16a1b46857c17f382d2d6a7aef254b569))
* **api:** work out a read's activities at the readAt it names ([5719a31](https://github.com/notice-cx/Ntasks/commit/5719a31fa36b874e61e71e677978a1224d31cad2))
* cut the Productivity page's days at midnight in the viewer's time zone ([1940fbd](https://github.com/notice-cx/Ntasks/commit/1940fbd719365546a7cb2e8c839590d08bb16a3c))
* cut the Productivity page's days at midnight in the viewer's time zone ([1cc51c6](https://github.com/notice-cx/Ntasks/commit/1cc51c628249e0e9aa2aa8e2b8d9b5a0748b8804))
* **github-adapter:** link to a task in a project the sender only reads ([85f9622](https://github.com/notice-cx/Ntasks/commit/85f9622840d4fbae39a858bd2366c611c8657c3e))
* **site:** say a merge can close a task left in progress ([352b4c7](https://github.com/notice-cx/Ntasks/commit/352b4c77bf0371c415240ffa00b5604de74bec30))
* **ui:** order an epic's closed tasks of the same close time as the Worker does ([ee47dd0](https://github.com/notice-cx/Ntasks/commit/ee47dd09defcb3f46e4596db4e06c8c6bdd0f634))

## [0.2.0](https://github.com/notice-cx/Ntasks/compare/v0.1.0...v0.2.0) (2026-11-10)


### Features

* **api:** ask a person to do steps and tick each one off ([9df6d18](https://github.com/notice-cx/Ntasks/commit/9df6d185b092d99077d5f7d79706bd823cf7b4cc))
* **api:** ask a person to do steps and tick each one off ([5647ba4](https://github.com/notice-cx/Ntasks/commit/5647ba4054d3e5e8ed990f8c32f2ec03f218936c))
* **api:** connect GitHub with one button through a GitHub App ([778ded7](https://github.com/notice-cx/Ntasks/commit/778ded75fd18a06f40ef45b12d926f8bb4dc329f))
* **api:** connect GitHub with one button through a GitHub App (waits for your approval: three new tables) ([8f835a1](https://github.com/notice-cx/Ntasks/commit/8f835a166e3a1596898102617bf8b428b2ea0761))
* **api:** give approvals a title and advise on unclear task titles ([69dc44b](https://github.com/notice-cx/Ntasks/commit/69dc44b29fd1e9dcd357bc3af8b5e77ef36316b9))
* **api:** give approvals a title and advise on unclear task titles ([b566ae2](https://github.com/notice-cx/Ntasks/commit/b566ae226779b82f303410da02638f7366a2d85c))
* **api:** let a connected app act as the person who signs in to it ([e5e331c](https://github.com/notice-cx/Ntasks/commit/e5e331cc678d04f8cbb5bd1011f86a60462538a8))
* **api:** let a person close a task as done on their own call ([16ee400](https://github.com/notice-cx/Ntasks/commit/16ee400d7db69fc2b4da5cf98a772d8d46720e87))
* **api:** let a person close a task as done on their own call ([a11cd4e](https://github.com/notice-cx/Ntasks/commit/a11cd4e62db51132d0b93f09e666d2ffe5c04f52))
* **api:** let a person free a task someone holds, on their own call ([e126466](https://github.com/notice-cx/Ntasks/commit/e1264660d21d33b6131f947b6eca0d01f53cc2c7))
* **api:** make every ask to a person name the exact place to act ([7a5fd60](https://github.com/notice-cx/Ntasks/commit/7a5fd60b402b6ceaa3084d112d0f00b9f47462e4))
* **api:** make every ask to a person name the exact place to act ([008f7d5](https://github.com/notice-cx/Ntasks/commit/008f7d5c029a15af9f28e11752fede1fe14928a3))
* **api:** move tasks to merged and live from a signed GitHub webhook ([2e8c1cf](https://github.com/notice-cx/Ntasks/commit/2e8c1cf241efa9ba525b29dc4ac30da54e846ed8))
* **api:** move tasks to merged and live from a signed GitHub webhook (waits for your approval: one new table) ([c5e3dee](https://github.com/notice-cx/Ntasks/commit/c5e3dee1a22794bb2122eba7b13e88acdfb95d8d))
* **api:** name a stalled task and let list_tasks list only those ([37cee6e](https://github.com/notice-cx/Ntasks/commit/37cee6ecffff24fe1ed5f690e650ef31e07062bc))
* **api:** name who acts in a person's sections and keep commands copyable ([222dd2c](https://github.com/notice-cx/Ntasks/commit/222dd2c491d786a2a23fd061a0ce0fb2cc3c15c7))
* **api:** show a task its epic's pinned facts and closed tasks ([c937e5c](https://github.com/notice-cx/Ntasks/commit/c937e5c3743c42f972ea11be3846ce08fb8bfcf4))
* **api:** show a task its epic's pinned facts and closed tasks ([96c30ea](https://github.com/notice-cx/Ntasks/commit/96c30ea82fabf4a3f0629e79552f293ef2757896))
* **domain:** say which of a task's criteria have their box ticked ([994a682](https://github.com/notice-cx/Ntasks/commit/994a68230764bdd7418f255e8b3729eaaed6a9c0))
* **github-adapter:** serve the Shared Work Protocol's core level over GitHub issues ([6dd0850](https://github.com/notice-cx/Ntasks/commit/6dd0850923d5c07e8c68452a785a20525cd4a401))
* **github-adapter:** serve the Shared Work Protocol's core level over GitHub issues ([ead4039](https://github.com/notice-cx/Ntasks/commit/ead40390dae6812ea26b06ac122a4c2efe1c2ab7))
* **mcp:** ask for What it changes and How we'll confirm in a request's context ([ae6d239](https://github.com/notice-cx/Ntasks/commit/ae6d2399990056a1441960eed65e6ef617132443))
* **mcp:** tell every agent to keep progress and hand-overs on the task ([0f579a8](https://github.com/notice-cx/Ntasks/commit/0f579a81e658f363383a5ebbdb9864de6c642963))
* **mcp:** tell every agent to keep progress and hand-overs on the task ([14db69a](https://github.com/notice-cx/Ntasks/commit/14db69ae7345c61ba8f90c081ccfdb52a1266bd3))
* show stalled tasks and let a person free one ([70103c4](https://github.com/notice-cx/Ntasks/commit/70103c41a7e1f34bccbe1b8bcbd750609b4b4709))
* **site:** publish the Shared Work Protocol at /spec ([da6df54](https://github.com/notice-cx/Ntasks/commit/da6df5481eaa91c431fd29635eeaa049ab9bab97))
* sort task pages and list_tasks by priority, dates or title ([3addd27](https://github.com/notice-cx/Ntasks/commit/3addd270654833f94a74d67c725438f7834ae221))
* sort task pages and list_tasks by priority, dates or title ([209334d](https://github.com/notice-cx/Ntasks/commit/209334d0cda99f055c205748b3aa48b71f9f017d))
* **spec:** add a conformance suite for the Shared Work Protocol ([8e16cc6](https://github.com/notice-cx/Ntasks/commit/8e16cc64c173ecfc710d9eb387c77e0ebe021748))
* **spec:** add a conformance suite for the Shared Work Protocol ([1838e17](https://github.com/notice-cx/Ntasks/commit/1838e17f6ebbd2a82a41f9bea8b5cf65648b80e5))
* **spec:** add the v0 draft of the Shared Work Protocol ([97700e1](https://github.com/notice-cx/Ntasks/commit/97700e1d2f36f8baa198c21a4dc72a958f738608))
* **spec:** define a stalled task and let a person free a held task ([6238530](https://github.com/notice-cx/Ntasks/commit/6238530addbacb3b3fb226f5ac2fae01052ac31d))
* **ui:** add the Epics tab and show each task's epic on Live ([9cbb617](https://github.com/notice-cx/Ntasks/commit/9cbb617c4a508406b4ff9a313bd5db720e90d610))
* **ui:** add the Epics tab and show each task's epic on Live ([b2f82af](https://github.com/notice-cx/Ntasks/commit/b2f82afa9bc234adaeb4952419e9707dbe7e8d1f))
* **ui:** close a task as done on the person's own call ([404c766](https://github.com/notice-cx/Ntasks/commit/404c766582a4a359120f78297544227a42101409))
* **ui:** close a task as done on the person's own call ([2e85fcb](https://github.com/notice-cx/Ntasks/commit/2e85fcb6fa8e38ccc0015d629249e1230e556fe4))
* **ui:** copy a code block or a task's id with one press ([068f7aa](https://github.com/notice-cx/Ntasks/commit/068f7aa48ec5ab085db841912081cde64b6984ed))
* **ui:** copy a code block or a task's id with one press ([0b3c701](https://github.com/notice-cx/Ntasks/commit/0b3c7013f86aafc649e94e6b889c726744a9b7e1))
* **ui:** give each page a browser title that leads with what it shows ([779561e](https://github.com/notice-cx/Ntasks/commit/779561ee97b5228a404f2fa1f75ac019cce74150))
* **ui:** give each page a browser title that leads with what it shows ([21fe871](https://github.com/notice-cx/Ntasks/commit/21fe8719fe90b7a99e202b18ef2fadb954ab528f))
* **ui:** link every web address in a task's title, text, code and steps ([2301b81](https://github.com/notice-cx/Ntasks/commit/2301b8196e71817ce0344c49104cd8b2ebcfbf5b))
* **ui:** link every web address in a task's title, text, code and steps ([d879c48](https://github.com/notice-cx/Ntasks/commit/d879c4889d587ebd8035c44beb2fea6a8622f136))
* **ui:** make the accent the Notice blue in place of indigo ([6b80532](https://github.com/notice-cx/Ntasks/commit/6b805328261869f40fa8f560d55b61aae27eee67))
* **ui:** make the accent the Notice blue in place of indigo ([7ccbebc](https://github.com/notice-cx/Ntasks/commit/7ccbebcd5c05cf02118578e915c4b848e3951a1b))
* **ui:** ship the web app's pages as the @ntasks/ui package ([2cec77c](https://github.com/notice-cx/Ntasks/commit/2cec77cb4796a014d84d5ac2672f3cbaee197b40))
* **ui:** ship the web app's pages as the @ntasks/ui package ([66a8baa](https://github.com/notice-cx/Ntasks/commit/66a8baa219c88b5509148f5b7424671177b6699c))
* **ui:** show a task's priority as a P0 to P4 tag with a tooltip ([3de5b23](https://github.com/notice-cx/Ntasks/commit/3de5b2308738941b322d18d08f1a773bb9086004))
* **ui:** show a task's priority as a P0 to P4 tag with a tooltip ([75df0e6](https://github.com/notice-cx/Ntasks/commit/75df0e6e404998ed53d8c336e66dd5c4ac39b9cb))
* **ui:** show how long waiting work has waited, from its creation ([e46f6f9](https://github.com/notice-cx/Ntasks/commit/e46f6f92be07c0e4dd8993242aaeea02471970b9))
* **ui:** show how long waiting work has waited, from its creation ([1f50738](https://github.com/notice-cx/Ntasks/commit/1f50738f6fda0a450ecd955836e9c916ad6bf07d))
* **ui:** show where a stalled task stopped and free it ([3138750](https://github.com/notice-cx/Ntasks/commit/3138750b4d330e1fbecea23417062e4e70356ce5))
* **ui:** tick off the steps of a request to do steps ([e8e3d96](https://github.com/notice-cx/Ntasks/commit/e8e3d961275e78f8c115433ab613ac8f02d2b506))
* **ui:** tick off the steps of a request to do steps ([aac523f](https://github.com/notice-cx/Ntasks/commit/aac523ff6bafb541263ecf6a3cc80ba5614e7e11))


### Bug Fixes

* answer review of the parent context ([8ab555d](https://github.com/notice-cx/Ntasks/commit/8ab555d39058892367ec26614699781da86e07f4))
* **api:** count only controls and runnable blocks as a place to act ([ddbc0b6](https://github.com/notice-cx/Ntasks/commit/ddbc0b6ef89a204082f48b450f6c6d7020a38c63))
* **api:** end a removed member's app tokens and refuse stray-origin writes ([fb23232](https://github.com/notice-cx/Ntasks/commit/fb23232a5853ddf8d18b7fcc640364a4f0dc4f55))
* **api:** fit a freed task's comment however long its work details ([3935589](https://github.com/notice-cx/Ntasks/commit/39355897425e7d5a808eaa3335cb08f8cc368e48))
* **api:** free only the claim the person's page showed ([79984a3](https://github.com/notice-cx/Ntasks/commit/79984a31fce5c02bbdafc1a4b108f04662162f69))
* **api:** keep deploy detection whole when a delivery's record fails ([3c24543](https://github.com/notice-cx/Ntasks/commit/3c2454350e2de6b4451d8d463320ef7277c5c2d9))
* **api:** keep work that ships no code out of Waiting for merge ([71d0c2e](https://github.com/notice-cx/Ntasks/commit/71d0c2ec0cc266fe92877a299fe5de6c6deea84c))
* **api:** keep work that ships no code out of Waiting for merge ([85ad7c2](https://github.com/notice-cx/Ntasks/commit/85ad7c2125eb2aa9e5ba1d7ef066c03fc7e86a43))
* **api:** refuse a relayed acceptance from a sender acting for nobody ([5020424](https://github.com/notice-cx/Ntasks/commit/502042482441acff3dbff312af5bcd370c657b0c))
* **api:** refuse a step marked both done and stuck in the engine ([d7c10b0](https://github.com/notice-cx/Ntasks/commit/d7c10b0196d6ed499e4d30db628f09ad11a910c3))
* **api:** refuse an approval description that reads as a Beads request ([96cf4fd](https://github.com/notice-cx/Ntasks/commit/96cf4fda0404620f0fbe1ec89203f701a72f6122))
* **deps:** resolve minimatch 11 for the lint tools ([08b8253](https://github.com/notice-cx/Ntasks/commit/08b825369bfa9e5e4d064fa623768d06539d8ffe))
* **deps:** resolve minimatch 11 for the lint tools ([5df7f1b](https://github.com/notice-cx/Ntasks/commit/5df7f1b88400dcef4d6dfd34c0b5fb40accd69b4))
* **github-adapter:** one id per issue, own argument names, and a config that cannot mix up senders ([734bb19](https://github.com/notice-cx/Ntasks/commit/734bb197d8d0f7786f20ca9db0d4672637daf76b))
* **github-adapter:** one id per issue, own argument names, and a config that cannot mix up senders ([5f15909](https://github.com/notice-cx/Ntasks/commit/5f15909b96e40466e938ee3fb435e612d72f92af))
* **github-adapter:** read GitHub's answers as carefully as its requests ([ffd0cbe](https://github.com/notice-cx/Ntasks/commit/ffd0cbea858e5b7745c5be5eeae720cbaad16741))
* **github-adapter:** refuse before the first GitHub call, and never file twice ([08fce33](https://github.com/notice-cx/Ntasks/commit/08fce333da6d9b6302d805c21fc447f6ff15c866))
* **mcp:** keep the on-the-task rule within what clients show ([81e405d](https://github.com/notice-cx/Ntasks/commit/81e405d4c50b9afd4be30bb46ba7913a13b135c0))
* **ui:** address review: root base path, version bounds, Worker page fonts ([347eebc](https://github.com/notice-cx/Ntasks/commit/347eebca10e95af2179a978f4227b2c0bd1d8b4f))
* **ui:** give each step a unique text id and label its row Your steps ([e126fea](https://github.com/notice-cx/Ntasks/commit/e126fea58a0cf9b61fd79d4e5fb41d4b5e0c862f))
* **ui:** keep Done, my call's criteria as its form showed them ([eab9ec9](https://github.com/notice-cx/Ntasks/commit/eab9ec9b4022da98c50e27ea0c4eca05773e9e68))
* **ui:** keep Done, my call's criteria as its form showed them ([290ba07](https://github.com/notice-cx/Ntasks/commit/290ba077c0e24dfd84e550f96ba58ef933784165))
* **ui:** leave a host's keys alone, and check apiOrigin once ([f0d5db1](https://github.com/notice-cx/Ntasks/commit/f0d5db1229e2d26d0fee41008eb57e7e8eea9be1))
* **ui:** lighten the dark accent so the selected option's ring reads ([88df711](https://github.com/notice-cx/Ntasks/commit/88df711d99b1a7d8ebcd6ca04c82ee9ced45e407))
* **ui:** name the week's first day as the server does, and read the whole project for Epics ([54d5134](https://github.com/notice-cx/Ntasks/commit/54d5134daa2c3b1264098b0179eb3bce4b2f7152))
* **ui:** no Created tip without a creation time, and test the deploy rows' age ([78fa4c3](https://github.com/notice-cx/Ntasks/commit/78fa4c33f6fb76f6ee3fe8d6b049139ab8040104))
* **ui:** offer Set up by hand beside a connected GitHub App ([42e377a](https://github.com/notice-cx/Ntasks/commit/42e377a9ec03fe0695826ebe7a1929f318bd86a2))
* **ui:** refuse an apiOrigin that is not on the web ([79a7bd3](https://github.com/notice-cx/Ntasks/commit/79a7bd3b6c7f7743c3fd1652adde1b21f0ee8892))
* **ui:** reset the dev page's margin where the scoped styles cannot reach ([b35f6c2](https://github.com/notice-cx/Ntasks/commit/b35f6c24f741056fd1f2fd6408ac9396478853bf))
* **ui:** say Copied in a status region, keeping the button's name ([559e29d](https://github.com/notice-cx/Ntasks/commit/559e29d6f99d877127b9084ab853a73e5b8602d4))
* **ui:** show copy failures in the gallery, select no closing line break ([fd1de91](https://github.com/notice-cx/Ntasks/commit/fd1de91138fa7da36e4a002865495b781c34a377))
* **ui:** typecheck and test the web app against the package's source ([04f43be](https://github.com/notice-cx/Ntasks/commit/04f43be916de9e28d68efe6e1e0266d9c2871059))
* write one freed-task comment for the Worker and the web app's fixture ([932aab8](https://github.com/notice-cx/Ntasks/commit/932aab88ba9ad90e406f0bf13f28d405bef7d4cb))
