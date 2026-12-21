import { translator } from './language.mjs'

export function sampleDiscussion({ steps, team, language }, index, replyTo) {
  const t = translator(language)
  if (team.blind) {
    const n = steps.length
    if (!index)
      return t(
        '新读者能否参与？材料是否易得？时间能否控制在十分钟内？',
        'Can newcomers join in? Are the supplies easy to find? Can we finish in ten minutes?',
      )
    if (index <= n) {
      const details = [
        t('两人一组，在地图上标出最想去的书中地点。', 'In pairs, mark a place from the book on a map.'),
        t(
          '每人写下一处想去的地方，把便签贴在白纸上。',
          'Write a place you would visit on a sticky note and put it on a blank sheet.',
        ),
        t(
          '请熟悉故事的读者朗读一小段，其他人猜地点。',
          'Invite a reader to read a passage and have everyone guess the setting.',
        ),
      ]
      return (
        t('## 周末读书会\n\n', '## Weekend book club\n\n') +
        details[(index - 1) % details.length] +
        t('\n\n**用时** ', '\n\n**Time** ') +
        (4 + (index % 6)) +
        t(' 分钟。', ' minutes.')
      )
    }
    if (index <= n * 2)
      return index % 2
        ? t(
            '活动简短，也容易准备。建议允许新读者写下想象中的地点，避免把读完书作为参与条件。',
            'The activity is short and easy to prepare. Let newcomers imagine a place so they can participate without finishing the book.',
          )
        : t(
            '建议保留地点线索，最后一分钟请大家找出相邻地点共有的关键词。',
            'Keep the location clues and use the last minute to find a word that connects two nearby places.',
          )
    return t(
      '## 十分钟，拼出书里的城\n\n| 用时 | 活动 |\n| --- | --- |\n| 2 分钟 | 听一段原文，也可以想象一座城。 |\n| 5 分钟 | 两人一组，把想去的地点写在便签上，贴到白纸上。 |\n| 3 分钟 | 用一个共同的词连接两个地点。 |\n\n**没读过书也能参加。** 只要说出你想去的第一站。',
      '## A city in a book, in ten minutes\n\n| Time | Activity |\n| --- | --- |\n| 2 min | Listen to a passage or imagine a city. |\n| 5 min | Work in pairs and put places on a paper map with sticky notes. |\n| 3 min | Connect two places with a word they share. |\n\n**No reading required.** Just pick your first stop.',
    )
  }
  const angles =
    language === 'en'
      ? ['the venue', 'newcomers', 'group activities', 'timing', 'supplies', 'invitations']
      : ['空间体验', '新读者参与', '现场互动', '时间安排', '所需材料', '邀请方式']
  if (!index)
    return JSON.stringify({
      tasks: steps.map((_, i) => ({
        id: i + 1,
        task: t(
          '从' + (angles[i] ?? `第 ${i + 1} 站的路线设计`) + '出发，设计一场城市读书会。',
          'Plan a city-themed book club. Focus on ' + (angles[i] ?? `the route to stop ${i + 1}`) + '.',
        ),
      })),
    })
  const rounds = [
    [
      t(
        '把书中的地点标在一张城市地图上。每人选一站读一小段，最后连成一条散步路线。虚构的地点怎么放？',
        'Mark places from the book on a city map. Everyone chooses a stop and reads a short passage, then we link the stops into a walk. How do we include fictional places?',
      ),
      t(
        '用一句话开场：「走进书里的城市，第一站想去哪儿？」没读过这本书的人也能猜。怎么留下大家的答案？',
        'Open with “If you stepped into the city in the book, where would you go first?” Even newcomers can guess. How could we collect their answers?',
      ),
      t(
        '两人一组，一个人读，另一个人画场景。不会画画的读者怎么办？',
        'Work in pairs. One person reads and the other draws a scene. How can people who prefer not to draw take part?',
      ),
      t(
        '先自由读书十分钟，再依次分享。人数多的时候怎样控制时长？',
        'Start with ten minutes of quiet reading and then take turns sharing. How do we keep a large group on schedule?',
      ),
      t(
        '给每人一张空白书签，写下书里最喜欢的一条街。怎么把它们串起来？',
        'Give everyone a blank bookmark and ask them to write down a favorite street from the book. How do we connect them?',
      ),
      t(
        '邀请大家带一本写城市的书来。临时加入的读者怎么参与？',
        'Invite everyone to bring a book about a city. How can people who join on the day take part?',
      ),
    ],
    [
      t(
        '虚构地点也能上图。只要说清相邻两站有什么联系，比如书店和码头都让人想到告别，就能连成一条路。',
        'Fictional places belong on the map too. Link neighboring stops by what they have in common. A bookstore and a pier might both remind us of farewells.',
      ),
      t(
        '第一站的提问很适合开场。我会把真实地图换成白纸，大家把答案写在便签上，随意贴出一座想象的城。',
        'That first-stop question makes a good opener. I would swap the map for blank paper and let everyone build an imaginary city out of sticky notes.',
      ),
      t(
        '可以两人合画一站，一人画图标，另一人读原文。只写地名也行。',
        'A pair could design one stop together. One person sketches a symbol while the other reads. Just writing the name of the place also works.',
      ),
      t(
        '可以先给每人一分钟写下第一站，再分组分享，减少排队时间。',
        'Give everyone one minute to name a first stop, then share in small groups to cut down on waiting.',
      ),
      t(
        '书签可以当地图上的站牌，背面标书名和页码。',
        'The bookmarks could serve as signs on the map. Put the book title and page number on the back.',
      ),
      t(
        '邀请函上直接印第一站的问题，让没带书的人也能加入。',
        'Print the first-stop question on the invitation so anyone can participate even without a book.',
      ),
    ],
    [
      t(
        '用「告别」连接书店和码头，比按距离画线更有意思。建议每条连线上都写一个共同的词。',
        'Linking the bookstore to the pier by the word “farewell” is more interesting than measuring distance. Label each connection with a shared word.',
      ),
      t(
        '我赞成白纸地图。为了让新读者也能开口，可以请他们先给两个地点找联系，再听别人读原文。',
        'I like the blank map. Ask newcomers to find a link between two places before someone reads the passage aloud.',
      ),
      t(
        '如果只写下地名，同组搭档可以先猜场景，猜完再读原文。',
        'If a reader writes only the place name, the other person can guess the scene before reading the passage.',
      ),
      t(
        '那就同时分组写便签，最后留五分钟一起走一遍这条路线。',
        'Let all groups write their notes at the same time. Save five minutes at the end to walk the route together.',
      ),
      t(
        '可以给每块站牌配一支粗笔，让下一位读者画路线。',
        'Leave a marker at each sign so the next reader can draw a route.',
      ),
      t(
        '邀请函可以用「书店和码头有什么共同点？」让大家先试一次。',
        'The invitation could ask “What do a bookstore and a pier have in common?” so people can try it in advance.',
      ),
    ],
    [
      t(
        '同一条线可以有两个词。保留不同读法，散场时让每人选一条最想走的路。',
        'A single line can carry two words. Keep both interpretations and let each person pick a favorite route before leaving.',
      ),
      t(
        '先猜再读能降低门槛。读完允许大家改一次连线词，留下前后两个版本。',
        'Guessing before reading makes it easier to join in. Let people revise their word once after reading, and keep both versions.',
      ),
      t(
        '把猜场景的机会留给新来的读者，熟悉书的人负责朗读。',
        'Let newcomers guess the scene and invite readers familiar with the book to read aloud.',
      ),
      t(
        '五分钟很紧，可以让每组只选两个地点集中分享。',
        'Five minutes is short. Each group could focus on just two places.',
      ),
      t(
        '再用彩笔把连线词写在空白书签上，结束时可以带走。',
        'Write the connecting words in color on blank bookmarks for everyone to take home.',
      ),
      t(
        '邀请函上可以先留一条空线，让读者带着自己的答案来。',
        'Leave a blank line on the invitation so readers can bring their own answers.',
      ),
    ],
  ]
  const phase = Math.floor((index - 1) / steps.length)
  if (!phase)
    return (
      rounds[0][index - 1] ??
      t(
        `第 ${index} 站建议在地图上留一块空白，让读者画出一个想象的地标并写下出处。`,
        `At stop ${index}, leave a blank space on the map for readers to draw an imaginary landmark and name its source.`,
      )
    )
  if (phase <= team.rounds) {
    if (team.live && team.callBudget && (phase > 1 || !replyTo)) return '<concentus-agree/>'
    if (team.live && steps.length > 2 && phase > 1) {
      const ideas = [
        t(
          '我把路线图放在入口，大家到场就可以贴出自己的第一站。',
          'Put the map by the entrance so people can add their first stop when they arrive.',
        ),
        t(
          '我会把第一站的提问印在门票背面。回答可以只写一个词。',
          'Print the opening question on the back of the ticket. A one-word answer is enough.',
        ),
        t(
          '每组留一张空卡，读者可以用画、写或朗读的方式补上新地点。',
          'Leave a blank card for each group. Readers can add a place by drawing, writing or reading aloud.',
        ),
        t(
          '每人先有一分钟思考，再把最后五分钟留给大家一起走完整条路线。',
          'Give everyone a minute to think and reserve the last five minutes to walk the route together.',
        ),
        t(
          '空白书签还可以记下相邻两站共同的关键词。',
          'The blank bookmark can also carry the word connecting two stops.',
        ),
        t(
          '邀请函上加一句「没带书也可以来，挑一站听听别人的故事」。',
          'Add a line to the invitation. “No book? Pick a stop and listen to a story.”',
        ),
      ]
      return (
        t(`回应 #${replyTo}，`, `Reply to #${replyTo} — `) +
        (phase === 2 ? ideas[(replyTo - 1) % ideas.length] : rounds[phase][(replyTo - 1) % angles.length])
      )
    }
    // Odd rounds address a peer's idea; even rounds revisit the speaker's own idea.
    const topic = phase % 2 ? replyTo - 1 : (index - 1) % steps.length
    return (
      t(`回应 #${replyTo}，`, `Reply to #${replyTo} — `) +
      (rounds[phase][topic] ??
        t(
          `第 ${topic + 1} 站可以附上页码，方便下一位读者找到相同的段落。`,
          `Add a page number at stop ${topic + 1} so the next reader can find the passage.`,
        ))
    )
  }
  return [
    t('离线演练 · 书里的一座城', 'Offline demo · A City in a Book'),
    t(
      '把 #1 的路线图和 #2 的开场问题结合起来，用联想代替真实距离，虚构的地点也能加入。',
      'Combine the route suggested by #1 and the opening question from #2. Link places by association so fictional locations can join the map.',
    ),
    t(
      '问大家「走进书里的城市，第一站想去哪儿？」把答案写在便签上，贴到白纸上。选两个地点，用一个词把它们连起来，比如用「告别」连接书店和码头。',
      'Ask “If you stepped into the city in the book, where would you go first?” Write the answers on sticky notes and place them on a blank sheet. Connect two places with a word, such as “farewell” between a bookstore and a pier.',
    ),
    team.rounds >= 2 &&
      t(
        '请没读过这本书的人先猜两站的联系，再由熟悉这段故事的读者朗读原文。',
        'Ask newcomers to guess the connection between two stops before someone familiar with the story reads the passage aloud.',
      ),
    team.rounds >= 3 &&
      t(
        '读后可以补一条不同的连线，保留两种理解。最后各选一条最想走的路线。',
        'After reading, add a second connection to keep both interpretations. Finish by choosing a favorite route.',
      ),
  ]
    .filter(Boolean)
    .join('\n\n')
}
