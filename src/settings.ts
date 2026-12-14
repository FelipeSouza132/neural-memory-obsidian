import { PluginSettingTab, Setting, type App } from 'obsidian';
import type NeuralMemoryPlugin from './main';
import { DEFAULT_RELATIONS, type RelationOptions } from './index/relations';
import { IRIS, type VisualSettings } from './visual';

export type QualityChoice = 'auto' | 'ultra' | 'high' | 'medium' | 'low';

export interface NeuralMemorySettings {
  maxFps: number;
  quality: QualityChoice;
  showInferred: boolean;
  openOnSelect: boolean;
  excludedFolders: string[];
  relations: RelationOptions;
  /** tudo o que o painel Ajustes controla (ver src/visual.ts) */
  visual: VisualSettings;
}

export const DEFAULT_SETTINGS: NeuralMemorySettings = {
  maxFps: 30,
  quality: 'auto',
  showInferred: true,
  openOnSelect: true,
  excludedFolders: ['.trash'],
  relations: { ...DEFAULT_RELATIONS },
  visual: { ...IRIS },
};

export class NeuralMemorySettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: NeuralMemoryPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const save = async (rebuild = false) => {
      await this.plugin.saveSettings();
      if (rebuild) this.plugin.requestRebuild();
      else this.plugin.applyLiveSettings();
    };
    containerEl.empty();

    new Setting(containerEl).setName('Desempenho').setHeading();
    new Setting(containerEl)
      .setName('Limite de FPS')
      .setDesc('Menos quadros, menos bateria. A rede só é desenhada com a aba aberta e visível.')
      .addDropdown((d) => {
        for (const v of [15, 24, 30, 45, 60]) d.addOption(String(v), `${v} fps`);
        d.setValue(String(s.maxFps)).onChange(async (v) => { s.maxFps = Number(v); await save(); });
      });
    new Setting(containerEl)
      .setName('Qualidade')
      .setDesc('Automática: baixa sozinha quando os quadros atrasam.')
      .addDropdown((d) =>
        d.addOptions({ auto: 'Automática', ultra: 'Ultra', high: 'Alta', medium: 'Média', low: 'Baixa' })
          .setValue(s.quality)
          .onChange(async (v) => { s.quality = v as QualityChoice; await save(); }),
      );
    new Setting(containerEl)
      .setName('Aparência da rede')
      .setDesc('Distâncias, ligações, pulsos, neurônios, câmera e luz ficam no botão "Ajustes", dentro da própria rede.')
      .addButton((b) => b.setButtonText('Abrir a rede').onClick(() => void this.plugin.activateView(true)));

    new Setting(containerEl).setName('Conexões').setHeading();
    new Setting(containerEl)
      .setName('Mostrar conexões inferidas')
      .setDesc('Confirmadas são os links que você escreveu. Inferidas são sugestões do plugin e nunca são gravadas nas notas.')
      .addToggle((t) => t.setValue(s.showInferred).onChange(async (v) => { s.showInferred = v; await save(true); }));
    new Setting(containerEl)
      .setName('Força mínima da inferência')
      .setDesc('Mais alto: menos conexões inferidas, mais seguras.')
      .addSlider((sl) => sl.setLimits(0.2, 0.8, 0.02).setValue(s.relations.threshold).setDynamicTooltip()
        .onChange(async (v) => { s.relations.threshold = v; await save(true); }));
    new Setting(containerEl)
      .setName('Inferidas por nota')
      .addSlider((sl) => sl.setLimits(1, 8, 1).setValue(s.relations.perNote).setDynamicTooltip()
        .onChange(async (v) => { s.relations.perNote = v; await save(true); }));
    const toggle = (name: string, key: 'useTags' | 'useProps' | 'useContext' | 'useSemantic', desc: string) =>
      new Setting(containerEl).setName(name).setDesc(desc)
        .addToggle((t) => t.setValue(s.relations[key]).onChange(async (v) => { s.relations[key] = v; await save(true); }));
    toggle('Por tags', 'useTags', 'Tags em comum, as raras pesam mais.');
    toggle('Por propriedades', 'useProps', 'Mesmo valor numa propriedade (datas ficam de fora).');
    toggle('Por contexto', 'useContext', 'Notas citadas pela mesma nota, ou que citam a mesma nota.');
    toggle('Por semelhança de texto', 'useSemantic', 'TF-IDF local, sem modelo nem internet.');

    new Setting(containerEl).setName('Notas').setHeading();
    new Setting(containerEl)
      .setName('Abrir a nota ao selecionar')
      .setDesc('Clique num neurônio abre a nota ao lado. Desligado: só pelo cartão ou com duplo clique.')
      .addToggle((t) => t.setValue(s.openOnSelect).onChange(async (v) => { s.openOnSelect = v; await save(); }));
    new Setting(containerEl)
      .setName('Pastas excluídas')
      .setDesc('Uma por linha. Os "arquivos excluídos" do Obsidian também ficam de fora.')
      .addTextArea((ta) => {
        ta.setValue(s.excludedFolders.join('\n')).onChange(async (v) => {
          s.excludedFolders = v.split('\n').map((x) => x.trim()).filter(Boolean);
          await save(true);
        });
        ta.inputEl.rows = 5;
      });
  }
}
