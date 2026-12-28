/* Local, opt-in recording. No URLs, account labels, payloads or error messages. */
var mirrorPerf = (function () {
  var run = null, last = null;
  function el(id) { return document.getElementById(id); }
  function display() {
    var toggle = el('perfToggle');
    if (!toggle) return;
    toggle.textContent = run ? '停止录制' : '录制 30 秒';
    el('perfCopy').disabled = !last || !!run || last.waiting;
    el('perfClear').disabled = !last || !!run;
    el('perfReport').textContent = run ? '录制中，可关闭设置并操作。30 秒后或退到后台自动结束。' :
      last ? report(last) : '手动开始，随后复现切页或刷新卡顿。只保留本次运行的最近一份记录。';
  }
  function summary(a) {
    if (!a.length) return '未采集';
    var v = a.slice().sort(function (a,b) { return a-b; });
    return v.length + ' 次，P95 ' + v[Math.ceil(v.length * .95)-1] + '，最大 ' + v[v.length-1] + ' ms';
  }
  // Only the fixed category leaves this function. Never retain a URL, body or key.
  function request(url, transport) {
    if (!run) return null;
    var path = String(url || '').replace(/^https?:\/\/[^/]+/i,'').split(/[?#]/)[0];
    var name = /\/models\/?$/.test(path) ? '模型目录' :
      /\/auth\/me$/.test(path) ? '账号资料' :
      /\/usage\//.test(path) ? '用量统计' :
      /\/(?:usage|billing)$/.test(path) ? '密钥额度' :
      /\/check[-_]?in(?:\/status)?$/.test(path) ? '签到相关' :
      /\/auth\/refresh$/.test(path) ? '会话续期' :
      /\/(?:api\/status|auth\/status)$/.test(path) ? '站型状态' :
      /\/user\/self$/.test(path) ? '用户身份' :
      /\/(?:api\/)?log(?:\/|$)/.test(path) ? '用量日志' :
      /\/(?:profile|info|user-info|credits?|wallet|balance|dashboard|session)$/.test(path) ? '账户补查' :
      /\/(?:tokens?|keys?)(?:\/|$)/.test(path) ? '令牌信息' :
      transport==='spSessionFetch' ? '站型包请求' : '其他';
    var g = run.requests[name] || (run.requests[name]={count:0, web:0, denied:0, failed:0, done:0});
    g.count++;
    if (transport === 'webFetch') g.web++;
    return g;
  }
  function part(name, t) {
    if (!run || t===null || t<run.start) return;
    var end=performance.now(), ms=end-t;
    var g=run.parts[name] || (run.parts[name]={count:0,peak:0,sum:0,slow:0});
    g.count++;g.sum+=ms;g.peak=Math.max(g.peak,ms);
    if (ms>=50) g.slow++;
    if (ms>=40 && run.spans.length<1024) run.spans.push([t,end]);
  }
  function tasks(r, entries) {
    entries.forEach(function (t) {
      r.tasks.push(Math.round(t.duration));
      r.windows.push([t.startTime,t.startTime+t.duration]);
    });
  }
  // Keep only timing and numeric source offsets from the bundled document.
  // No script URLs, handler names, call stacks or station details.
  function longFrames(r, entries) {
    entries.forEach(function (f) {
      if (f.startTime<r.start) return;
      r.frameLong++;
      (f.scripts || []).forEach(function (s) {
        if (s.duration<40) return;
        var where=s.sourceURL===location.href && Number.isSafeInteger(s.sourceCharPosition) && s.sourceCharPosition>=0
          ? '#'+s.sourceCharPosition : '未定位';
        var g=r.scripts[where] || (r.scripts[where]={count:0, peak:0, layout:0});
        g.count++;
        g.peak=Math.max(g.peak, Math.round(s.duration));
        g.layout=Math.max(g.layout, Math.round(s.forcedStyleAndLayoutDuration || 0));
      });
    });
  }
  function report(r) {
    var n = r.native, a = ['镜站 · 本机性能记录　' + ((r.end-r.start)/1000).toFixed(1) + ' 秒',
      'Android 窗口绘制　' + (r.waiting ? '汇总中' : n && n.n ? n.n + ' 帧样本，P95 ' +
        (n.p95===1000?'≥':'') + n.p95 + '，最大 ' + n.peak + ' ms，缺报 ' + n.lost + (Number.isSafeInteger(n.repeated) && n.repeated>0 ? '，合并相邻重复 '+n.repeated : '') : '未采集'),
      '页面帧回调间隔　' + summary(r.gaps), '超过 50 ms　' + r.slow + ' 次，其中同步期间 ' + r.busy,
      '主线程长任务　' + (r.supported ? r.tasks.length+' 次，最长 '+(r.tasks.length?Math.max.apply(null,r.tasks):0)+' ms' : '不支持'),
      '在途批量任务　' + (r.bgPeak ? ('峰值 ' + r.bgPeak + ' 项（' + Object.keys(r.bgKinds).map(function (k) { return k + ':' + r.bgKinds[k]; }).join('，') + '）') : '无'),
      '总览构建　' + summary(r.overview), '工具构建　' + summary(r.tools),
      '请求提交到原生桥　' + summary(r.bridge), '凭据批量读取　' + summary(r.store),
      '切换首帧估算　' + summary(r.tabs.map(function (t) {return t.frame;}).filter(Number.isFinite)),
      '点击等待 / 处理 / 首帧估算 / 后续更新（毫秒）'];
    r.tabs.slice(-12).forEach(function (t) {
      a.push(t.name+(t.busy?'·同步中':'')+'　'+[t.queue,t.js,t.frame,t.work].map(function (x) {
        return Number.isFinite(x) ? x : '–';
      }).join(' / '));
    });
    var req=Object.keys(r.requests), parts=Object.keys(r.parts);
    if(req.length) a.push('请求分类　总数 / 网页通道 / 401或403 / 其他失败 / 未返回');
    req.forEach(function(k) {
      var g=r.requests[k];
      a.push(k+'　'+[g.count,g.web,g.denied,g.failed,g.count-g.done].join(' / '));
    });
    if(parts.length) a.push('同步操作　次数 / 合计 / 最长（毫秒） / ≥50 ms 次数');
    parts.sort(function(x,y){return r.parts[y].peak-r.parts[x].peak;}).forEach(function(k) {
      var g=r.parts[k];
      a.push(k+'　'+[g.count,Math.round(g.sum),Math.round(g.peak*10)/10,g.slow].join(' / '));
    });
    if (r.windows.length) {
      var covered=r.windows.filter(function(w) {
        return r.spans.some(function(span){return Math.min(span[1],w[1])-Math.max(span[0],w[0])>=40;});
      }).length;
      a.push('与单项同步操作重叠至少 40 ms 的长任务　'+covered+' / '+r.windows.length);
    }
    if (r.frameLong) {
      a.push('页面长帧　'+r.frameLong+' 次，耗时脚本位置 / 次数 / 最长 / 最长强制布局（毫秒）');
      Object.keys(r.scripts).sort(function(a,b){return r.scripts[b].peak-r.scripts[a].peak;}).slice(0,6).forEach(function(k){
        var g=r.scripts[k];
        a.push([k,g.count,g.peak,g.layout].join(' / '));
      });
    }
    a.push('窗口样本数不代表显示帧率。首帧为估算，提交耗时不含异步等待。');
    return a.join('\n');
  }
  function nativeStart(r) {
    var b=window.MuseBridge;
    if (!b || !b.startFrameCapture || !b.endFrameCapture) return;
    r.id=genUniqueId('frames');
    httpCallbacks[r.id]=function (data) {
      clearTimeout(r.timeout);
      r.waiting=false;
      if (data && ['n','p95','peak','lost'].every(function (k) {
        return Number.isSafeInteger(data[k]) && data[k]>=0;
      })) r.native=data;
      r.id=null;
      if (r===last) display();
    };
    try { b.startFrameCapture(r.id); }
    catch (_) { delete httpCallbacks[r.id];r.id=null; }
  }
  function start() {
    if (run || document.hidden || isAppLockedNow()) return;
    clear();
    var initSched = (window.MirrorBgScheduler && typeof MirrorBgScheduler.snapshot === 'function') ? MirrorBgScheduler.snapshot() : { total: 0, counts: {} };
    var r=run={start:performance.now(),frameLong:0,scripts:{},requests:{},parts:{},spans:[],windows:[],gaps:[],tasks:[],slow:0,busy:0,tools:[],overview:[],bridge:[],store:[],tabs:[],bgPeak:initSched.total,bgKinds:Object.assign({},initSched.counts)};
    var previous=r.start;
    function tick() {
      if (r!==run) return;
      var now=performance.now(), gap=now-previous;
      if (r.gaps.length<10000) r.gaps.push(Math.round(gap));
      if (window.MirrorBgScheduler && typeof MirrorBgScheduler.snapshot === 'function') {
        var sc = MirrorBgScheduler.snapshot();
        if (sc.total > r.bgPeak) r.bgPeak = sc.total;
        Object.keys(sc.counts).forEach(function (k) { r.bgKinds[k] = Math.max(r.bgKinds[k] || 0, sc.counts[k]); });
      }
      if (gap>50) {r.slow++;if(refreshing || (r.bgPeak > 0 && window.MirrorBgScheduler && MirrorBgScheduler.snapshot().total > 0))r.busy++;}
      previous=now;
      r.frame=requestAnimationFrame(tick);
    }
    if (window.PerformanceObserver && (PerformanceObserver.supportedEntryTypes || []).indexOf('longtask')>=0) {
      try {
        r.observer=new PerformanceObserver(function (list) {
          if (r===run) tasks(r,list.getEntries());
        });
        r.observer.observe({entryTypes:['longtask']});
        r.supported=true;
      } catch (_) { r.supported=false; }
    }
    if (window.PerformanceObserver && (PerformanceObserver.supportedEntryTypes || []).indexOf('long-animation-frame')>=0) {
      try {
        r.frameObserver=new PerformanceObserver(function (list) {
          if (r===run) longFrames(r,list.getEntries());
        });
        r.frameObserver.observe({type:'long-animation-frame'});
      } catch (_) { r.frameObserver=null; }
    }
    nativeStart(r);
    r.frame=requestAnimationFrame(tick);
    r.stop=setTimeout(stop,30000);
    display();
  }
  function stop() {
    if (!run) return;
    var r=last=run;run=null;r.end=performance.now();
    cancelAnimationFrame(r.frame);clearTimeout(r.stop);
    Object.keys(r.requests).forEach(function (k) { r.requests[k]=Object.assign({},r.requests[k]); });
    if (r.frameObserver) {
      longFrames(r,r.frameObserver.takeRecords());
      r.frameObserver.disconnect();r.frameObserver=null;
    }
    if (r.observer) {tasks(r,r.observer.takeRecords());r.observer.disconnect();r.observer=null;}
    if (r.id) {
      r.waiting=true;
      r.timeout=setTimeout(function () {
        delete httpCallbacks[r.id];r.waiting=false;r.id=null;
        if (r===last) display();
      },1800);
      try { window.MuseBridge.endFrameCapture(r.id); } catch (_) { httpCallbacks[r.id]({}); }
    }
    display();
  }
  function clear() {
    if (run) return;
    if (last && last.id) {delete httpCallbacks[last.id];clearTimeout(last.timeout);}
    last=null;display();
  }
  document.addEventListener('visibilitychange',function () {if (document.hidden) stop();});
  window.addEventListener('pagehide',stop);
  return {
    toggle:function () {if(run)stop();else start();}, stop:stop, clear:clear,
    copy:function () {if(last&&!run&&!last.waiting&&!isAppLockedNow())copyTextWithTip(report(last),'已复制性能记录');},
    tab:function (row,name) {
      if (!run) return;
      row.name=name||'页面';
      if (run.tabs.length<512) run.tabs.push(row);
    },
    request:request, part:part,
    begin:function () {return run?performance.now():null;},
    end:function (type,t) {
      if(run && t!==null && t>=run.start && run[type].length<4096) run[type].push(Math.round((performance.now()-t)*10)/10);
    }
  };
})();
