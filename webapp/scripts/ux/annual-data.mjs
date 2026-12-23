import assert from 'node:assert/strict'
import {activity,publications} from '../../src/widgets/snow-town/year.js'
const result=activity({timeZone:'Asia/Shanghai',tasks:[
 '2026-01-01T15:59:00Z','2026-01-01T19:59:00Z','2026-01-01T20:00:00Z','2026-12-01T08:00:00Z'
].map(at=>({at:Date.parse(at)}))})
assert.equal(result.latest.time,'03:59')
assert.equal(result.latest.date,'1 月 2 日')
assert.deepEqual(result.months,[3,0,0,0,0,0,0,0,0,0,0,1])
assert.equal(result.star[0],'天鹅座')
assert.equal(activity({tasks:[]}).star,null)
const art={id:'a',publish_version:2,created_at:'2026-03-01'}
assert.equal(publications([art,art,{...art,id:'b',publish_version:0},{...art,id:'c',created_at:'2025-03-02'}],2026),1)
assert.equal(publications(undefined,2026),null)
assert.equal(publications([{...art,created_at:null}],2026),null)
console.log('year OK')
