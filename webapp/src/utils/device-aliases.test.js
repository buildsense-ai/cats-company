import { it,expect,vi } from 'vitest';
import { saveDeviceAlias } from './device-aliases';
import { api } from '../api';
vi.mock('../api', () => ({
  getAuthRevision:()=>1,
  api:{openPersonalWorkbench:vi.fn(),savePersonalWorkbench:vi.fn()},
}));

it('跨端并发时重读版本，保留其他设备和工作台设置',async()=>{
  const record={id:'x',revision:1,definition:{title:'小屋',deviceAliases:{mac:'家里'}}};
  api.openPersonalWorkbench.mockResolvedValue({deviceAliasSync:true,app:record});
  api.savePersonalWorkbench.mockImplementationOnce(async()=>{
    record.revision=2;
    record.definition.deviceAliases.pc='书房';
    throw {status:409};
  }).mockImplementation(async(id,data)=>({app:data}));
  expect(await saveDeviceAlias(1,'$cloud','云')).toEqual({synced:true,aliases:{pc:'书房',mac:'家里',$cloud:'云'}});
  expect(api.savePersonalWorkbench.mock.calls[1][1]).toMatchObject({revision:2,definition:{title:'小屋'}});
  expect((await saveDeviceAlias(1,'pc','')).aliases).toEqual({mac:'家里'});
});
it('旧服务器不报同步成功',async()=>{
  api.openPersonalWorkbench.mockResolvedValue({app:{}});
  expect((await saveDeviceAlias(2,'pc','公司')).synced).toBe(false);
});
