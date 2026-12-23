"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
// Verified against live ID7 resources on 2026-11-17: CheckBox in installed
// apps, DropDownMenu in OEM apps, and the running Store's progress bar.
// SDK component types and OEM widget templates must agree or RHMI init fails.
const supported = {
  slider: new Set(["LT_Slider_LeftJustified_Fill_Steps"]),
  checkBox: new Set(["LT_CheckBox_1Row"]),
  dropDownMenu: new Set(["LT_DropDownMenu_1Row_2Col3070"]),
  progressBar: new Set([undefined]),
};
test("native checkbox, dropdown and progress controls use type-compatible live ID7 templates", () => {
  const xml = fs.readFileSync(
    path.join(
      __dirname,
      "../idrive/rhmiData/uiDescriptions/ID7/application.xml",
    ),
    "utf8",
  );
  let checked = 0;
  for (const match of xml.matchAll(/<component\s+([^>]+)>/g)) {
    const attrs = {};
    for (const a of match[1].matchAll(/([A-Za-z]+)="([^"]*)"/g))
      attrs[a[1]] = a[2];
    if (!supported[attrs.type]) continue;
    checked++;
    assert.ok(
      supported[attrs.type].has(attrs.widget),
      `component ${attrs.id}: ${attrs.widget} is not a validated ${attrs.type} template`,
    );
  }
  assert.ok(checked >= 10, "all new native control types must be covered");
});
test("native title components have text rows without unsupported visibility or focus properties", () => {
  const data = require("../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json");
  let count = 0;
  for (const state of Object.values(data.containers))
    for (const c of Object.values(state.components || {}))
      if (c.type === "title") {
        count++;
        assert.deepEqual(
          c.properties || {},
          {},
          c.name + " has unsupported title properties",
        );
      }
  assert.equal(count, 10);
  const xml = fs.readFileSync(
    path.join(
      __dirname,
      "../idrive/rhmiData/uiDescriptions/ID7/application.xml",
    ),
    "utf8",
  );
  for (const m of xml.matchAll(
    /<component\b([^>]*?)\/>|<component\b([^>]*?)>([\s\S]*?)<\/component>/g,
  )) {
    const attrs = m[1] || m[2];
    if (/\btype="title"/.test(attrs))
      assert.doesNotMatch(
        m[3] || "",
        /<property\b/,
        "Native title XML cannot carry visibility/focus properties",
      );
  }
});
test("native dropdowns declare HeaderText and ItemText instead of the unsupported Text row model", () => {
  const data = require("../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json");
  const names = [];
  for (const state of Object.values(data.containers))
    for (const c of Object.values(state.components || {}))
      if (c.type === "dropDownMenu") {
        names.push(c.name);
        assert.ok(c.cells && c.cells.HeaderText, c.name + " needs HeaderText");
        for (const row of c.rows) {
          assert.ok(row.ItemText, c.name + " needs ItemText");
          assert.equal(
            row.Text,
            undefined,
            c.name + " cannot send a Text row model",
          );
        }
      }
  assert.deepEqual(names.sort(), ["ABOUT_PHONE_LIST", "BACKUP_HISTORY", "DEV_PHONE_LIST", "DRIVES_LIST", "HEALTH_SECTION"]);
});
test("native backup and drive screens belong to the home entry navigation tree", () => {
  const data = require("../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json");
  const xml = fs.readFileSync(path.join(__dirname,"../idrive/rhmiData/uiDescriptions/ID7/application.xml"),"utf8");
  for (const [id,parent] of [[200,1],[300,200],[1100,1],[400,1100],[500,900],[900,1],[940,900],[960,900],[600,1],[700,1]]) {
    assert.deepEqual(data.containers[id].properties.ParentState,{value:parent,type:"UInt"});
    const body = xml.match(new RegExp('<container id="'+id+'"[^>]*>([\\s\\S]*?)</container>'))[1];
    assert.match(body,new RegExp('<property id="9" value="'+parent+'"\\s*/>'));
  }
});
test("drive progress uses the validated SDK default instead of an offset media template",()=>{
 const xml=fs.readFileSync(path.join(__dirname,"../idrive/rhmiData/uiDescriptions/ID7/application.xml"),"utf8");
 const bars=[...xml.matchAll(/<component[^>]*type="progressBar"[^>]*>/g)];assert.equal(bars.length,6);
 for(const [bar] of bars)assert.doesNotMatch(bar,/widget=/);
});
test("single-line drive headings do not reserve three native rows above their progress bar",()=>{
 const xml=fs.readFileSync(path.join(__dirname,"../idrive/rhmiData/uiDescriptions/ID7/application.xml"),"utf8");
 for(const id of [218,220,222,224,226])assert.match(xml,new RegExp('<component id="'+id+'" type="button" widget="LT_Button_1Row"'));
});
test("pending upload drive rows are focusable native buttons for rotary scrolling",()=>{
 const d=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json');const xml=fs.readFileSync(path.join(__dirname,'../idrive/rhmiData/uiDescriptions/ID7/application.xml'),'utf8');
 for(const id of [218,220,222,224,226]){const c=d.containers[200].components[id];assert.equal(c.type,'button');assert.equal(c.properties.Focusable.value,3);assert.match(xml,new RegExp('<component id="'+id+'" type="button" widget="LT_Button_1Row"'));
 }
});
test('remote backup options have native right-hand previews and the phone route comes first',()=>{
 const data=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json').containers[200].components;
 const xml=fs.readFileSync(path.join(__dirname,'../idrive/rhmiData/uiDescriptions/ID7/application.xml'),'utf8');
 const state=xml.match(/<container id="200"[^>]*>([\s\S]*?)<\/container>/)[1];
 assert.match(state.match(/<component[^>]+>/)[0],/id="20"/);
 for(const id of [20,21,211,212,214,215,241,237]){
   const preview=data[data[id].properties.Preview.value];
   assert.equal(preview.type,'preview');
   assert.ok(preview.rows[0].Description.value.length>15);
 }
});
test('Connect Phone places the Wi-Fi and Tailscale checkboxes side by side in the native list', () => {
  const data = require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json');
  const xml = fs.readFileSync(path.join(__dirname,'../idrive/rhmiData/uiDescriptions/ID7/application.xml'),'utf8');
  const components = data.containers[500].components;
  assert.equal(components[514].name,'PHONE_LOCAL_WIFI');
  assert.equal(components[516].name,'PHONE_TAILSCALE');
  assert.equal(components[516].rows[0].eParam_RowSelected.value,false);
  assert.equal(components[517].name,'PHONE_TAILSCALE_STATUS');
  assert.match(xml,/<component id="514" type="checkBox"[^>]+>[\s\S]*?<\/component>\s*<component id="516" type="checkBox" widget="LT_CheckBox_1Row"/);
  assert.match(xml,/<component id="517" type="preview" widget="LT_PreviewTable_1Text"/);
});
